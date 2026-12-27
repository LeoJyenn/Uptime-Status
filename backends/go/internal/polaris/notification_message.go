package polaris

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

//go:embed alert-copy.json
var alertCopyJSON []byte
var alertCopy = func() map[string]Object {
	var copy map[string]Object
	if err := json.Unmarshal(alertCopyJSON, &copy); err != nil {
		panic(err)
	}
	return copy
}()

func alertLanguage(config Object) string {
	language := str(config, "language")
	if notificationCopy[language] == nil || alertCopy[language] == nil {
		return "en-US"
	}
	return language
}

// Render once for every provider. The body never includes the title; only
// transports without a title field combine them, after any required escaping.
func notificationMessage(event, config Object) (string, string) {
	language := alertLanguage(config)
	text, copy := notificationCopy[language], alertCopy[language]
	phase, group := alertPhase(event), alertGroup(event)
	when := alertTime(integer(event, "at"))
	if phase == "test" {
		return "🔵 " + str(copy, "test"), str(text, "testBody") + "\n" + when
	}
	label := func(key string, limit int) string {
		return alertLabel(str(event, key), config, str(event, "monitorTarget"), limit)
	}
	name := label("monitorName", 52)
	if name == "" {
		name = str(copy, group)
	}
	badge, state := "🔴", str(copy, "serviceDown")
	switch phase {
	case "warn":
		badge, state = "🟠", str(text, "warn")
	case "recovery":
		badge, state = "🟢", str(copy, "serviceUp")
		switch {
		case event["prevStatus"] == nil && integer(event, "status") == 1:
			state = str(text, "up")
		case group == "agents":
			state = str(copy, "online")
		case group == "ai":
			state = str(copy, "aiUp")
		}
	case "fault":
		switch group {
		case "agents":
			state = str(copy, "offline")
		case "ai":
			state = str(copy, "aiDown")
		}
	}
	var first, second, duration string
	if sec := number(event["durationSec"]); phase == "recovery" && sec > 0 && sec <= 9007199254740991 && sec == math.Trunc(sec) {
		duration = str(copy, "duration") + " " + alertDuration(int64(sec), copy)
	}
	title := alertJoin(" · ", name, state)
	switch group {
	case "sync":
		key := "syncFailed"
		if phase == "recovery" {
			key = "syncRecovered"
		}
		title = formatCopy(str(text, key), map[string]string{"name": name})
		if event["subscriptionAffectedItems"] != nil {
			first = formatCopy(str(text, "syncAffected"), map[string]string{"value": fmt.Sprint(integer(event, "subscriptionAffectedItems"))})
		}
		if ts := integer(event, "subscriptionLastSuccessAt"); ts > 0 {
			last := time.Unix(ts, 0).In(notificationZone).Format(time.DateTime)
			second = formatCopy(str(text, "syncLastSuccess"), map[string]string{"value": last})
		}
	case "resources", "agents":
		// An agent's live.v measures CPU usage, not latency.
		first = label("location", 40)
		if group == "resources" {
			rule, value := alertResourceInfo(event, copy)
			title = alertJoin(" · ", name, rule, state)
			first = alertJoin(" · ", first, value)
		} else if phase == "fault" {
			first = alertJoin(" · ", first, str(copy, "heartbeat"))
		}
	default:
		if group == "ai" {
			if channel := label("aiChannelName", 36); channel != "" {
				first = str(copy, "channel") + " " + channel
			}
		}
		code := alertStatusCode(event)
		if code != 0 {
			first = alertJoin(" · ", first, fmt.Sprintf("HTTP %d", code))
		}
		first = alertJoin(" · ", first, alertDiagnostic(event, copy, phase, group, code))
		if ms, ok := aiStrictNumber(event["latencyMs"]); ok && ms >= 0 {
			second = fmt.Sprintf("%s %.0f ms", str(copy, "latency"), math.Round(ms))
		}
	}
	return badge + " " + title, alertJoin("\n", first, alertJoin(" · ", second, duration), when)
}

func alertDuration(sec int64, copy Object) string {
	days, hours, minutes, seconds := sec/86400, sec/3600%24, sec/60%60, sec%60
	d, h, m, s := copy["day"], copy["hour"], copy["minute"], copy["second"]
	switch {
	case days > 0:
		return fmt.Sprintf("%d%s%02d%s%02d%s", days, d, hours, h, minutes, m)
	case hours > 0:
		return fmt.Sprintf("%d%s%02d%s%02d%s", hours, h, minutes, m, seconds, s)
	case minutes > 0:
		return fmt.Sprintf("%d%s%02d%s", minutes, m, seconds, s)
	default:
		return fmt.Sprintf("%d%s", seconds, s)
	}
}

func alertResource(event Object) string {
	rule := str(event, "resourceRule")
	key := strings.Split(str(event, "eventKey"), ":")
	if key[0] == "resource" && len(key) >= 2 {
		rule = key[1]
	} else if key[0] == "traffic" || key[0] == "billing" {
		rule = key[0]
	}
	if contains([]string{"cpu", "memory", "disk", "load", "traffic", "billing"}, rule) {
		return rule
	}
	return ""
}

func alertGroup(event Object) string {
	switch {
	case event["eventKind"] == "subscription_sync":
		return "sync"
	case event["eventKind"] == "agent_resource" || strings.HasPrefix(str(event, "eventKey"), "resource:") || str(event, "resourceRule") != "" ||
		event["monitorType"] == "agent" && (integer(event, "status") == 2 || integer(event, "status") == 1 && integer(event, "prevStatus") == 2):
		return "resources"
	case event["monitorType"] == "agent":
		return "agents"
	case event["monitorType"] == "ai" || event["monitorType"] == "subscription_model" || event["eventKind"] == "ai_state" || str(event, "aiModelId") != "":
		return "ai"
	default:
		return "monitors"
	}
}

func alertPhase(event Object) string {
	key := strings.Split(str(event, "eventKey"), ":")
	switch {
	case boolean(event["isTest"]):
		return "test"
	case integer(event, "status") == 1 || len(key) == 3 && key[0] == "resource" && key[1] != "" && key[2] == "recovery":
		return "recovery"
	case integer(event, "status") == 2:
		return "warn"
	default:
		return "fault"
	}
}

var (
	alertUnsafeLabel = regexp.MustCompile(`(?i)[:/]/|[?&#@]|\b(?:bearer|authorization|cookie|api[_-]?key|token|secret|password)\s*[:= ]|\bsk-[\w-]{8,}`)
	alertReading     = regexp.MustCompile(`^(cpu|memory|disk|load) (?:recovered to )?(\d+(?:\.\d+)?)(?: exceeded (\d+(?:\.\d+)?))?$`)
	alertTraffic     = regexp.MustCompile(`^Traffic usage (\d+(?:\.\d+)?%)`)
	alertExpiry      = regexp.MustCompile(`· expires (\d{4}-\d{2}-\d{2}) · (-?\d{1,6}) days left`)
	alertHTTP        = regexp.MustCompile(`(?i)\bHTTP ([1-5]\d\d)\b`)
	alertBadResponse = regexp.MustCompile(`invalid_response|response_mismatch|schema_mismatch|invalid_embedding|invalid_tool_call`)
)

func alertStatusCode(event Object) int {
	if code := number(event["statusCode"]); code >= 100 && code <= 599 && code == math.Trunc(code) {
		return int(code)
	}
	// Some legacy events have only a human-readable HTTP result.
	if match := alertHTTP.FindStringSubmatch(str(event, "message")); match != nil {
		code, _ := strconv.Atoi(match[1])
		return code
	}
	return 0
}

// Names are the only free text. Never include credentials, control
// characters, raw monitored URLs or untrusted diagnostic text.
func alertLabel(text string, config Object, target string, limit int) string {
	text = strings.Join(strings.FieldsFunc(text, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	}), " ")
	if text == "" || alertUnsafeLabel.MatchString(text) || scrubNotificationText(text, config, false) != text {
		return ""
	}
	// For agents and models the target can be the display name itself.
	if strings.ContainsAny(target, "@?#") && scrubNotificationText(text, Object{"url": target}, true) != text {
		return ""
	}
	return truncateRunes(text, limit)
}

func alertResourceInfo(event, copy Object) (string, string) {
	rule := alertResource(event)
	reading, threshold := event["resourceValue"], event["resourceThreshold"]
	if reading == nil {
		if match := alertReading.FindStringSubmatch(str(event, "message")); match != nil && (rule == "" || rule == match[1]) {
			rule = match[1]
			reading, _ = strconv.ParseFloat(match[2], 64)
			if threshold == nil && match[3] != "" {
				threshold, _ = strconv.ParseFloat(match[3], 64)
			}
		}
	}
	label, value := str(copy, rule), ""
	switch rule {
	case "billing":
		key := strings.TrimPrefix(str(event, "eventKey"), "billing:")
		if i := strings.LastIndexByte(key, ':'); i > 0 {
			if date, ok := billingDate(key[:i]); ok {
				value = str(copy, "expires") + " " + date.In(notificationZone).Format(time.DateOnly)
			}
		}
	case "traffic":
		if match := alertTraffic.FindStringSubmatch(str(event, "message")); match != nil {
			value = match[1]
		}
	case "cpu", "memory", "disk", "load":
		unit := "%"
		if rule == "load" {
			unit = ""
		}
		if n, ok := aiStrictNumber(reading); ok {
			value = fmt.Sprintf("%.1f%s", n, unit)
			if limit, ok := aiStrictNumber(threshold); ok {
				value += fmt.Sprintf(" ≥ %g%s", limit, unit)
			}
		}
	default:
		label = str(copy, "resources")
	}
	return label, value
}

func alertDiagnostic(event, copy Object, phase, group string, code int) string {
	message := strings.ToLower(str(event, "message"))
	if match := alertExpiry.FindStringSubmatch(message); match != nil {
		prefix := ""
		if strings.Contains(message, "ssl:") {
			prefix = "SSL · "
		}
		return prefix + str(copy, "expires") + " " + match[1] + " · " + match[2] + str(copy, "day")
	}
	if phase == "recovery" {
		return ""
	}
	switch {
	case strings.Contains(message, "quota_exhausted"):
		return str(copy, "quota")
	case code == 429 || strings.Contains(message, "rate_limit"):
		return str(copy, "limited")
	case code == 401 || code == 403 || strings.Contains(message, "authentication") || strings.Contains(message, "permission_denied"):
		return str(copy, "auth")
	case code == 408 || code == 504 || strings.Contains(message, "timeout") || strings.Contains(message, "timed out") || strings.Contains(message, "deadline exceeded") || strings.Contains(message, "超时"):
		return str(copy, "timeout")
	case strings.Contains(message, "connect") || strings.Contains(message, "network") || strings.Contains(message, "no such host") || strings.Contains(message, "dns") || strings.Contains(message, "econn") || strings.Contains(message, "fetch failed"):
		return str(copy, "connection")
	case code == 503:
		return "Service Unavailable"
	case alertBadResponse.MatchString(message) || group == "ai" && phase == "fault" && code >= 200 && code < 300:
		return str(copy, "badResponse")
	case phase == "fault" && code < 400:
		return str(copy, "httpError")
	}
	return ""
}

func alertTime(ts int64) string {
	return time.Unix(ts, 0).In(notificationZone).Format("01-02 15:04:05")
}

func alertJoin(separator string, values ...string) string {
	var parts []string
	for _, value := range values {
		if value != "" {
			parts = append(parts, value)
		}
	}
	return strings.Join(parts, separator)
}

var alertRegion = regexp.MustCompile(`^(?:\p{L}[\p{L}\p{M} ’'-]{0,47}, ?)?[A-Za-z]{2}$`)

// Use the settled phase, not the last alert or latest sample. Retries,
// maintenance, pending observations and repeat alerts must not restart it.
func alertMonitorFacts(m, previous, live Object, now int64) Object {
	before, after := settledMonitorStatus(previous), settledMonitorStatus(live)
	since := integer(previous, "alert_state_since")
	var facts Object
	if after == 0 || after == 2 {
		if before != after {
			live["alert_state_since"] = now
		} else if since > 0 && since <= now {
			live["alert_state_since"] = since
		}
	} else if (before == 0 || before == 2) && since > 0 && now > since {
		facts = Object{"durationSec": now - since}
	}
	if m["type"] != "agent" {
		return facts
	}
	if facts == nil {
		facts = Object{}
	}
	// agentId is reserved for host-level routing and outbox ordering.
	facts["monitorAgentId"] = m["agent_id"]
	if region := str(m, "_alertRegion"); alertRegion.MatchString(region) {
		facts["location"] = region
	}
	if after != 2 && !(before == 2 && after == 1) {
		return facts
	}
	// Go settles all resource rules as a single warning. Prefer the same
	// active rule across readings, then a fixed order, not Go map order.
	readings := object(m["_alertReadings"])
	rule := str(previous, "alert_resource")
	if after == 2 {
		for _, candidate := range []string{rule, "cpu", "memory", "disk", "load"} {
			if boolean(object(object(readings[candidate])["state"])["active"]) {
				rule = candidate
				break
			}
		}
		if rule != "" {
			live["alert_resource"] = rule
		}
	}
	// A change of the affected resource can occur without an aggregate
	// status change. Never attribute the entire warning to the last rule.
	if after == 1 {
		delete(facts, "durationSec")
	}
	if rule != "" {
		facts["resourceRule"] = rule
		if reading := object(readings[rule]); reading != nil {
			state := object(reading["state"])
			start, end := integer(state, "activated_at"), integer(reading, "reportedAt")
			if after == 1 && boolean(reading["wasActive"]) && !boolean(state["active"]) && start > 0 && end > start {
				facts["durationSec"] = end - start
			}
			facts["resourceValue"] = reading["value"]
			if after == 2 && number(reading["value"]) >= number(reading["threshold"]) {
				facts["resourceThreshold"] = reading["threshold"]
			}
		}
	}
	return facts
}
