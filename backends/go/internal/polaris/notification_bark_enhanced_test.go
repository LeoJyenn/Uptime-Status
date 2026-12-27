package polaris

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBarkOptionsAndTestRoute(t *testing.T) {
	for key, invalid := range map[string]any{
		"fault_level": "off", "fault_sound": "arbitrary",
		"recovery_level": "urgent", "recovery_sound": "", "auto_group": true,
		"panel_origin": nil,
	} {
		if got := notificationConfigError("bark", Object{"device_key": "device", key: invalid}); got != "bark_options_invalid" {
			t.Errorf("%s: %q", key, got)
		}
	}
	for _, origin := range []string{"http://panel.test", "//panel.test", "https://user:pw@panel.test", "https://panel.test/app", "https://panel.test//", "https://panel.test?", "https://panel.test/#", "https://panel.test:99999", "https://panel.test%2f", `https://panel.test\foo`} {
		config := Object{"device_key": "device", "panel_origin": origin}
		if notificationConfigError("bark", config) != "bark_options_invalid" || barkLink(Object{"monitorId": "monitor"}, config) != "" {
			t.Errorf("unsafe origin %q", origin)
		}
	}
	s := newTestServer(t)
	code, result := s.request(t, "POST", "/api/notifications", Object{"name": "invalid", "type": "bark", "config": Object{"device_key": "device", "auto_group": false}}, true)
	if code != 400 || result["error"] != "bark_options_invalid" {
		t.Fatal("non-string option silently dropped", code, result)
	}
	requests := make(chan Object, 1)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload Object
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		requests <- payload
		_ = json.NewEncoder(w).Encode(Object{"code": 200})
	}))
	defer server.Close()
	transport := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = transport }()
	config := Object{"device_key": "fixture-device", "server": server.URL, "panel_origin": "https://panel.test/", "style": "classic", "show_duration": "false", "language": "zh-CN"}
	code, result = s.request(t, "POST", "/api/notifications", Object{"name": "push", "type": "bark", "config": config}, true)
	expectStatus(t, code, 201, result)
	stored, err := s.app.store.get(context.Background(), "notification", str(result, "id"))
	if err != nil || object(stored["config"])["style"] != nil || object(stored["config"])["show_duration"] != nil {
		t.Fatal("retired notification options persisted", err)
	}
	code, result = s.request(t, "POST", "/api/notifications/"+str(result, "id")+"/test", nil, true)
	if code != 200 || result["ok"] != true {
		t.Fatal(code, result)
	}
	if p := <-requests; p["title"] != "🔵 测试通知" || p["level"] != "active" || p["sound"] != nil || p["url"] != nil {
		t.Fatal(p)
	}
}

func renderTestBark(event, config Object) Object {
	title, body := notificationMessage(event, config)
	return barkPayload(event, config, title, body)
}

func TestBarkDefaultsAndOverrides(t *testing.T) {
	e := Object{"monitorName": "Site", "monitorType": "http", "monitorId": "m:01", "prevStatus": 2, "status": 1, "durationSec": 3662, "at": 1798732862, "latencyMs": 9.5, "statusCode": 200}
	cfg := Object{"panel_origin": "https://panel.test/"}
	payload := func() Object { return renderTestBark(e, cfg) }
	if p := payload(); p["title"] != "🟢 Site · Recovered" || p["body"] != "HTTP 200\nLatency 10 ms · Duration 1h01m02s\n01-01 00:01:02" || p["url"] != "https://panel.test/admin?monitor=m%3A01" || p["level"] != "active" || p["sound"] != "chime" || p["group"] != "Uptime · Monitors" {
		t.Fatal(p)
	}
	cfg["group"], cfg["recovery_level"], cfg["show_duration"] = " custom ", "passive", "false"
	if p := payload(); p["group"] != "custom" || p["level"] != "passive" || p["sound"] != nil || !strings.Contains(str(p, "body"), "Duration") {
		t.Fatal(p)
	}
	delete(cfg, "group")
	cfg["auto_group"], cfg["fault_level"], cfg["fault_sound"] = "false", "timeSensitive", "default"
	e["status"], e["message"] = 0, "timeout: user supplied text"
	if p := payload(); p["title"] != "🔴 Site · Service down" || p["level"] != "timeSensitive" || p["sound"] != nil || p["group"] != nil || !strings.HasPrefix(str(p, "body"), "HTTP 200 · Timed out\n") {
		t.Fatal(p)
	}
	for seconds, want := range map[int64]string{9: "9s", 65: "1m05s", 90063: "1d01h01m"} {
		if got := alertDuration(seconds, alertCopy["en-US"]); got != want {
			t.Errorf("duration %d: %s", seconds, got)
		}
	}
}

func TestBarkAIQueueDurationAndPrivacy(t *testing.T) {
	e := Object{"announced": "down", "settled": "down", "checkedAt": 200, "failureSince": 55, "failureSinceEstimated": true}
	captureAIRecovery(e, 300)
	if e["pendingRecoverySec"] != nil {
		t.Fatal("estimated duration", e)
	}
	e["failureSinceEstimated"] = false
	captureAIRecovery(e, 300)
	e["settled"], e["outcome"], e["runId"], e["alertPending"] = "up", "ok", "run-id", true
	captureAIRecovery(e, 600)
	if integer(e, "pendingRecoverySec") != 245 {
		t.Fatal("duration extended during maintenance", e)
	}
	app := newTestServer(t).app
	model := Object{"id": "model", "name": "Model One", "intervalSec": 300}
	channel := Object{"id": "channel", "name": "Primary"}
	if err := app.store.mutate(context.Background(), func(tx *transaction) error {
		for _, kind := range []string{"webhook", "bark"} {
			if err := tx.put("notification", kind, Object{"id": kind, "type": kind, "active": true}); err != nil {
				return err
			}
		}
		if err := app.aiAlert(tx, model, channel, e, false, 600); err != nil {
			return err
		}
		rows, err := tx.list("outbox")
		if err != nil || len(rows) != 2 {
			t.Errorf("unexpected outbox: %v %v", err, rows)
			return err
		}
		for _, row := range rows {
			event := object(row["event"])
			if integer(event, "durationSec") != 245 || event["aiChannelName"] != "Primary" {
				t.Error("missing shared facts", event)
			}
			config := Object{"panel_origin": "https://panel.test"}
			p := renderTestBark(event, config)
			if p["url"] != "https://panel.test/admin/ai/channel?model=model" || !strings.HasPrefix(str(p, "body"), "Channel: Primary\nDuration 4m05s\n") {
				t.Error(p)
			}
			event["message"], event["monitorName"], event["aiChannelName"] = "Bearer leak", "https://user:pw@site.test/private?token=leak", "sk-privatekey"
			event["status"], event["statusCode"] = 0, 429
			p = renderTestBark(event, config)
			if p["title"] != "🔴 AI · Model unavailable" || p["body"] != "HTTP 429 · Rate limited\n01-01 08:10:00" || p["sound"] != "healthnotification" || p["level"] != "critical" {
				t.Error(p)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestBarkAgentAndSettledDuration(t *testing.T) {
	m := Object{"type": "agent", "agent_id": "host", "_alertRegion": "Paris, FR", "_alertReadings": Object{
		"cpu": Object{"value": 96.5, "threshold": 90, "state": Object{"active": true}},
	}}
	first := Object{"st": 2}
	facts := alertMonitorFacts(m, Object{"st": 1}, first, 100)
	facts["monitorType"], facts["monitorName"], facts["prevStatus"], facts["status"], facts["latencyMs"] = "agent", "Node", 1, 2, 96.5
	cfg := Object{"panel_origin": "https://panel.test"}
	payload := func() Object { return renderTestBark(facts, cfg) }
	if p := payload(); p["title"] != "🟠 Node · CPU · WARN" || p["level"] != "timeSensitive" || p["sound"] != "bell" || p["url"] != "https://panel.test/admin/agents/host" || p["body"] != "Paris, FR · 96.5% ≥ 90%\n01-01 08:00:00" {
		t.Fatal(p)
	}
	facts["prevStatus"], facts["eventKey"] = 2, "resource:cpu:recovery"
	if p := payload(); p["title"] != "🟢 Node · CPU · Recovered" || p["level"] != "active" || p["sound"] != "chime" {
		t.Fatal(p)
	}
	pending := Object{"st": 4, "settled_st": 2}
	alertMonitorFacts(m, first, pending, 170)
	m["_alertReadings"] = Object{"cpu": Object{"state": Object{"activated_at": 120, "active": false}, "wasActive": true, "reportedAt": 218, "value": 35}}
	if got := alertMonitorFacts(m, pending, Object{"st": 1}, 230); integer(got, "durationSec") != 98 || got["resourceRule"] != "cpu" {
		t.Fatal(got)
	}
	if got := alertMonitorFacts(nil, pending, Object{"st": 1}, 230); integer(got, "durationSec") != 130 {
		t.Fatal(got)
	}
	if got := alertMonitorFacts(nil, Object{"st": 0, "ts": 200, "last_alert_at": 100}, Object{"st": 1}, 230); got["durationSec"] != nil {
		t.Fatal("inferred incident start", got)
	}
	facts = Object{"monitorType": "agent", "status": 1, "prevStatus": 0, "monitorName": "Node"}
	if p := payload(); p["title"] != "🟢 Node · Online" || p["group"] != "Uptime · Servers" {
		t.Fatal(p)
	}
	facts = Object{"eventKind": "subscription_sync", "monitorName": "Feeds", "subscriptionLastSuccessAt": 1, "subscriptionAffectedItems": 3, "at": 30, "status": 0, "message": "private", "monitorId": "feed"}
	if p := payload(); p["url"] != nil || p["body"] != "Affected items: 3\nLast successful sync: 1970-01-01 08:00:01\n01-01 08:00:30" {
		t.Fatal(p)
	}
}
