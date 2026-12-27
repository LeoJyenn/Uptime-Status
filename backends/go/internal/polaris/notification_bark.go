package polaris

import (
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

var barkChoices = map[string][]string{
	"fault_level":    {"critical", "timeSensitive", "active", "passive"},
	"recovery_level": {"critical", "timeSensitive", "active", "passive"},
	"fault_sound":    {"healthnotification", "bell", "chime", "default"},
	"recovery_sound": {"healthnotification", "bell", "chime", "default"},
	"auto_group":     {"true", "false"},
}

func barkOptionsError(config Object) string {
	for key, allowed := range barkChoices {
		if _, set := config[key]; set && !contains(allowed, str(config, key)) {
			return "bark_options_invalid"
		}
	}
	if raw, set := config["panel_origin"]; set {
		origin, ok := raw.(string)
		if !ok || strings.TrimSpace(origin) != "" && barkOrigin(origin) == "" {
			return "bark_options_invalid"
		}
	}
	return ""
}

func barkOrigin(raw string) string {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
		strings.ContainsAny(raw, "?#\\%") || u.Path != "" && u.Path != "/" || strings.HasSuffix(u.Host, ":") {
		return ""
	}
	if strings.ContainsFunc(raw, unicode.IsSpace) {
		return ""
	}
	host := strings.ToLower(u.Host)
	if strings.ContainsAny(host, "[]") || strings.Contains(u.Hostname(), ":") {
		if addr, err := netip.ParseAddr(u.Hostname()); err != nil || !addr.Is6() || !strings.HasPrefix(host, "[") {
			return ""
		}
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil {
			return ""
		}
		if n == 443 {
			host = strings.TrimSuffix(host, ":"+port)
		}
	}
	return "https://" + host
}

var barkID = regexp.MustCompile(`^[a-zA-Z0-9_:-]{1,180}$`)

// Always revalidate persisted configuration. Never use a monitored URL or
// an arbitrary event-supplied URL as a tap destination.
func barkLink(event, config Object) string {
	origin := barkOrigin(str(config, "panel_origin"))
	if origin == "" || boolean(event["isTest"]) || event["eventKind"] == "subscription_sync" ||
		event["sourceType"] == "subscription" || str(event, "subscriptionId") != "" || str(event, "subscriptionItemId") != "" ||
		strings.HasPrefix(str(event, "monitorType"), "subscription_") || strings.HasPrefix(str(event, "monitorId"), "subscription:") {
		return ""
	}
	if event["monitorType"] == "ai" || str(event, "aiModelId") != "" {
		channel, model := str(event, "aiChannelId"), str(event, "aiModelId")
		if barkID.MatchString(channel) && barkID.MatchString(model) {
			return origin + "/admin/ai/" + url.QueryEscape(channel) + "?model=" + url.QueryEscape(model)
		}
		return ""
	}
	agent := str(event, "monitorAgentId")
	if agent == "" {
		agent = str(event, "barkAgentId") // queued before unified notifications
	}
	if agent == "" {
		agent = str(event, "agentId")
	}
	if barkID.MatchString(agent) {
		return origin + "/admin/agents/" + url.QueryEscape(agent)
	}
	if id := str(event, "monitorId"); barkID.MatchString(id) {
		return origin + "/admin?monitor=" + url.QueryEscape(id)
	}
	return ""
}

func barkPayload(event, config Object, title, body string) Object {
	phase := alertPhase(event)
	level, sound := "critical", "healthnotification"
	switch phase {
	case "recovery":
		level, sound = "active", "chime"
	case "warn":
		level, sound = "timeSensitive", "bell"
	case "test":
		level, sound = "active", "default"
	}
	if phase == "fault" || phase == "recovery" {
		if key := phase + "_level"; contains(barkChoices[key], str(config, key)) {
			level = str(config, key)
		}
		if key := phase + "_sound"; contains(barkChoices[key], str(config, key)) {
			sound = str(config, key)
		}
	}
	payload := Object{"title": title, "body": body, "level": level}
	if level != "passive" && sound != "default" {
		payload["sound"] = sound
	}
	if explicit := strings.TrimSpace(str(config, "group")); explicit != "" {
		payload["group"] = explicit
	} else if config["auto_group"] != "false" && config["auto_group"] != false {
		payload["group"] = "Uptime · " + str(alertCopy[alertLanguage(config)], alertGroup(event))
	}
	if icon := strings.TrimSpace(str(config, "icon")); icon != "" {
		payload["icon"] = icon
	}
	if link := barkLink(event, config); link != "" {
		payload["url"] = link
	}
	return payload
}
