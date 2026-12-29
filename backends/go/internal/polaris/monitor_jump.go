package polaris

import (
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/net/idna"
)

var jumpHostLabel = regexp.MustCompile(`(?i)^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`)
var jumpNumericLabel = regexp.MustCompile(`(?i)^(?:[0-9]+|0x[0-9a-f]+)$`)

func monitorJumpVisibility(value any) string {
	if value == "public" {
		return "public"
	}
	return "private"
}

// Reuse only explicit, unambiguous HTTP(S) URLs. Never strip a query or fragment.
// This is button eligibility, not a secret scanner or server-side fetch policy.
func monitorJumpURL(value any) string {
	target, ok := value.(string)
	if !ok || !regexp.MustCompile(`(?i)^https?://`).MatchString(target) {
		return ""
	}
	// Inspect raw authority before net/url decodes escaped non-ASCII hostname bytes.
	// Neither encoded hostnames nor any credentials are eligible jump targets.
	authority := strings.SplitN(target[strings.Index(target, "://")+3:], "/", 2)[0]
	if authority == "" || strings.ContainsAny(authority, "@%") {
		return ""
	}
	for _, r := range target {
		if unicode.IsSpace(r) || r <= 0x1f || r >= 0x7f && r <= 0x9f || strings.ContainsRune(`\?#`, r) {
			return ""
		}
	}
	for i := 0; i < len(target); i++ {
		if target[i] != '%' {
			continue
		}
		if i+2 >= len(target) {
			return ""
		}
		b, err := strconv.ParseUint(target[i+1:i+3], 16, 8)
		if err != nil || b <= 0x1f || b == 0x7f || b == 0x5c {
			return ""
		}
		i += 2
	}
	u, err := url.Parse(target)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Opaque != "" || u.Host == "" || u.User != nil || strings.Contains(u.Host, "@") || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return ""
	}
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 || n > 65535 {
			return ""
		}
	}
	host := u.Hostname()
	if host == "" {
		return ""
	}
	if strings.Contains(host, ":") {
		if net.ParseIP(host) == nil || !strings.HasPrefix(u.Host, "[") {
			return ""
		}
		return target
	}
	ascii, err := idna.Lookup.ToASCII(host)
	if err != nil {
		return ""
	}
	name := strings.TrimSuffix(ascii, ".")
	if ip := net.ParseIP(name); ip != nil {
		if ip.To4() == nil || host != ip.String() {
			return ""
		}
		return target
	}
	labels := strings.Split(name, ".")
	// WHATWG treats a numeric final label as IPv4, including legacy one/two-part forms.
	if len(name) > 253 || jumpNumericLabel.MatchString(labels[len(labels)-1]) {
		return ""
	}
	for _, label := range labels {
		if len(label) > 63 || !jumpHostLabel.MatchString(label) {
			return ""
		}
	}
	return target
}

func monitorJumpFields(m Object, admin bool) Object {
	visibility := monitorJumpVisibility(options(m)["jump_visibility"])
	fields := Object{"jump_visibility": visibility}
	target := ""
	if str(m, "type") == "http" {
		target = monitorJumpURL(m["target"])
	}
	if admin {
		fields["jump_url"] = nil
		if target != "" {
			fields["jump_url"] = target
		}
	} else if visibility == "public" && target != "" {
		fields["jump_url"] = target
	}
	return fields
}

func (a *App) monitorJumpLinks(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "private, no-store")
	monitors, err := a.store.list(r.Context(), "monitor")
	if err != nil {
		return err
	}
	links := []Object{}
	for _, m := range monitors {
		fields := monitorJumpFields(m, true)
		if target := str(fields, "jump_url"); target != "" {
			links = append(links, Object{"id": m["num_id"], "jump_visibility": fields["jump_visibility"], "jump_url": target})
		}
	}
	respond(w, 200, Object{"links": links})
	return nil
}
