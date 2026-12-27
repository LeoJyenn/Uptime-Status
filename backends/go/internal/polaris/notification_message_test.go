package polaris

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestNotificationBeijingTime(t *testing.T) {
	for language, text := range notificationCopy {
		for key := range alertCopy["en-US"] {
			if str(alertCopy[language], key) == "" {
				t.Fatalf("%s: missing %s", language, key)
			}
		}
		event := Object{"monitorName": "Site", "status": 1, "at": 1798732862}
		config := Object{"language": language}
		title, normal := notificationMessage(event, config)
		if title != "🟢 Site · "+str(text, "up") || normal != "01-01 00:01:02" {
			t.Fatalf("%s: first reading: %s / %s", language, title, normal)
		}
		event["eventKind"] = "subscription_sync"
		event["subscriptionLastSuccessAt"] = 1798732742
		_, sync := notificationMessage(event, config)
		if !strings.HasSuffix(sync, "\n01-01 00:01:02") || !strings.Contains(sync, "2026-12-31 23:59:02") {
			t.Fatalf("%s: incorrect notification time: %s", language, sync)
		}
	}
}

func TestNotificationFacts(t *testing.T) {
	cases := []struct {
		event Object
		title string
		body  string
	}{
		{Object{"status": 0, "message": "http 503: private", "latencyMs": 9.5}, "🔴 Site · Service down", "HTTP 503 · Service Unavailable\nLatency 10 ms"},
		{Object{"status": 0, "statusCode": 502, "message": "HTTP 404"}, "🔴 Site · Service down", "HTTP 502"},
		{Object{"status": 2, "statusCode": 503.5, "latencyMs": "bad"}, "🟠 Site · WARN", ""},
		{Object{"status": 1, "prevStatus": 2, "durationSec": 90}, "🟢 Site · Recovered", "Duration 1m30s"},
		{Object{"status": 0, "monitorType": "agent", "latencyMs": 96, "location": "Paris, FR"}, "🔴 Site · Offline", "Paris, FR · Heartbeat overdue"},
		{Object{"status": 2, "monitorType": "agent", "eventKey": "traffic:x", "message": "Traffic usage 87.50% (private)"}, "🟠 Site · Traffic · WARN", "87.50%"},
		{Object{"status": 2, "monitorType": "agent", "eventKey": "billing:2027-01-01T20:00:00.000Z:123"}, "🟠 Site · Renewal · WARN", "Expiry 2027-01-02"},
		{Object{"status": 0, "monitorType": "ai", "aiChannelName": "Main", "statusCode": 200, "message": "invalid_response"}, "🔴 Site · Model unavailable", "Channel: Main · HTTP 200 · Invalid response"},
		{Object{"status": 0, "eventKind": "ai_state", "statusCode": 201, "message": "unknown"}, "🔴 Site · Model unavailable", "HTTP 201 · Invalid response"},
		{Object{"status": 0, "monitorType": "ai", "statusCode": 429, "message": "quota_exhausted"}, "🔴 Site · Model unavailable", "HTTP 429 · Quota exhausted"},
		{Object{"status": 1, "monitorType": "subscription_model", "prevStatus": 0, "durationSec": 1.5}, "🟢 Site · Model recovered", ""},
	}
	for _, tc := range cases {
		tc.event["monitorName"], tc.event["monitorTarget"] = "Site", "Site"
		title, body := notificationMessage(tc.event, Object{"style": "classic", "show_duration": "false"})
		if title != tc.title || body != alertJoin("\n", tc.body, "01-01 08:00:00") {
			t.Errorf("%v: %q / %q", tc.event, title, body)
		}
	}
}

func TestNotificationPrivacy(t *testing.T) {
	for _, name := range []string{"https://example.org/path", "Bearer private", "hook-private", "query-private", "sk-12345678", "account-private", "api-private"} {
		event := Object{"monitorName": name, "monitorType": "ai", "monitorTarget": "https://account-private:pw@example.com/?key=query-private", "aiChannelName": name, "message": "Bearer private", "status": 0}
		title, body := notificationMessage(event, Object{"webhook_url": "https://example.test/hook-private", "bot_token": "api-private"})
		if title != "🔴 AI · Model unavailable" || body != "Request failed\n01-01 08:00:00" {
			t.Fatalf("unsafe name %q in: %s / %s", name, title, body)
		}
	}
}

func TestNotificationLegacyQueue(t *testing.T) {
	for _, tc := range []struct{ key, message, title, body string }{
		{"resource:cpu:warning", "cpu 96.5 exceeded 90", "🟠 Node · CPU · WARN", "96.5% ≥ 90%"},
		{"resource:load:recovery", "load recovered to 2.1", "🟢 Node · Load · Recovered", "2.1"},
		{"resource:disk:warning", "disk 1.2 exceeded 0.1 token", "🟠 Node · Disk · WARN", ""},
	} {
		title, body := notificationMessage(Object{"monitorName": "Node", "monitorType": "agent", "status": 2, "eventKey": tc.key, "message": tc.message}, nil)
		if title != tc.title || body != alertJoin("\n", tc.body, "01-01 08:00:00") {
			t.Fatalf("%s: %s / %s", tc.key, title, body)
		}
	}
	sub := Object{"id": "s", "name": "Source", "category": "model", "runtime": Object{"failureSince": 1}}
	sync := subscriptionEvent(sub, nil, nil, "down", "up", "subscription_sync", 75)
	if title, body := notificationMessage(sync, nil); title != "🟢 Subscription sync recovered: Source" || body != "Duration 1m14s\n01-01 08:01:15" {
		t.Fatalf("sync: %s / %s", title, body)
	}
	item := Object{"id": "m", "name": "Model", "observation": Object{"latencyMs": 0.5}}
	event := subscriptionEvent(sub, item, nil, "up", "down", "ai_state", 75)
	if link := barkLink(event, Object{"panel_origin": "https://status.test"}); link != "" || event["latencyMs"] != 0.5 || event["durationSec"] != nil {
		t.Fatalf("subscription item: %s / %v", link, event)
	}
}

// Exercise actual request encoding without any network or listening socket.
type alertTransport func(*http.Request) (*http.Response, error)

func (f alertTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestNotificationWireFormat(t *testing.T) {
	original := http.DefaultTransport
	defer func() { http.DefaultTransport = original }()
	resetQQBotTokenCache()
	defer resetQQBotTokenCache()
	event := Object{"monitorName": "<API>", "status": 0, "prevStatus": 1, "at": 1700000000, "statusCode": 503, "message": "HTTP 503", "latencyMs": 99.5}
	const title = "🔴 <API> · Service down"
	const body = "HTTP 503 · Service Unavailable\nLatency 100 ms\n11-15 06:13:20"
	config := Object{"url": "https://example.test/notify", "webhook_url": "https://example.test/notify", "secret": "fake-secret", "bot_token": "fake-bot", "chat_id": "1", "sendkey": "sctp123ttest", "key": "stored-config", "device_key": "fixture-device", "app_id": "102030405", "client_secret": "qq-fixture-secret", "target_type": "group", "target_id": "GROUP_OPENID_1"}
	for _, kind := range notificationTypes {
		t.Run(kind, func(t *testing.T) {
			var got, auth string
			http.DefaultTransport = alertTransport(func(r *http.Request) (*http.Response, error) {
				raw, err := io.ReadAll(r.Body)
				if err != nil {
					return nil, err
				}
				got, auth = string(raw), r.Header.Get("Authorization")
				reply := `{"ok":true,"code":0,"id":"test","access_token":"fake-token","expires_in":7200}`
				if kind == "bark" {
					reply = `{"code":200}`
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(reply))}, nil
			})
			result, _ := notificationAttempt(context.Background(), Object{"type": kind, "config": config}, event)
			if result["ok"] != true {
				t.Fatal(result)
			}
			if kind == "serverchan" {
				form, err := url.ParseQuery(got)
				if err != nil || form.Get("title") != title || form.Get("desp") != body {
					t.Fatal(got)
				}
				return
			}
			p, err := decodeObject(got)
			if err != nil {
				t.Fatal(err)
			}
			text, want := str(p, "text"), title+"\n"+body
			switch kind {
			case "bark", "apprise":
				text = str(p, "title") + "\n" + str(p, "body")
			case "telegram":
				want = "<b>🔴 &lt;API&gt; · Service down</b>\n" + body
			case "slack":
				want = "🔴 &lt;API&gt; · Service down\n" + body
			case "discord":
				text, want = str(p, "content"), "🔴 \\<API\\> · Service down\n"+body
				if encode(object(p["allowed_mentions"])["parse"]) != "[]" {
					t.Fatal(got)
				}
			case "feishu":
				text = str(object(p["content"]), "text")
			case "qqbot":
				text = str(p, "content")
			case "webhook":
				if p["time"] != iso(1700000000) || auth != "Bearer fake-secret" || p["message"] != "HTTP 503" || p["event"] != "down" {
					t.Fatal(got)
				}
			}
			if text != want {
				t.Fatalf("want %q, got %q", want, text)
			}
		})
	}
}
