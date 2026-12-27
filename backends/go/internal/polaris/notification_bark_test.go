package polaris

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBarkNotificationValidationAndDelivery(t *testing.T) {
	for _, tc := range []struct {
		name   string
		config Object
		want   string
	}{
		{"missing device_key", Object{"device_key": "  "}, "bark_key_required"},
		{"plaintext server", Object{"server": "http://bark.example.com", "device_key": "abc"}, "bark_server_invalid"},
		{"default server", Object{"device_key": "abc"}, ""},
		{"self-hosted server", Object{"server": "https://bark.example.com", "device_key": "abc"}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := notificationConfigError("bark", tc.config); got != tc.want {
				t.Fatalf("got error %q, want %q", got, tc.want)
			}
		})
	}

	var gotPath string
	var gotPayload Object
	mode := "ok"
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotPayload)
		if mode == "ok" {
			_ = json.NewEncoder(w).Encode(Object{"code": 200, "message": "success"})
		} else {
			_ = json.NewEncoder(w).Encode(Object{"code": 400, "message": "device key not found"})
		}
	}))
	defer mock.Close()

	channel := Object{
		"id":   "bark-1",
		"type": "bark",
		"config": Object{
			"server":     mock.URL + "/",
			"device_key": "barkkey123",
			"group":      "uptime",
			"icon":       "https://example.com/i.png",
			"language":   "en-US",
		},
	}
	event := Object{
		"monitorId": "m1", "monitorName": "prod site", "monitorTarget": "https://example.com",
		"monitorType": "http", "status": int64(0), "prevStatus": int64(1), "at": int64(1700000000),
		"message": "HTTP 503",
	}
	result, _ := notificationAttempt(context.Background(), channel, event)
	if result["ok"] != true {
		t.Fatalf("expected ok, got %v", result)
	}
	if gotPath != "/barkkey123" {
		t.Fatalf("got path %q, want /barkkey123", gotPath)
	}
	if gotPayload["level"] != "critical" || gotPayload["sound"] != "healthnotification" {
		t.Fatalf("expected critical level + healthnotification sound, got %v", gotPayload)
	}
	if gotPayload["group"] != "uptime" || gotPayload["icon"] != "https://example.com/i.png" {
		t.Fatalf("expected group/icon passthrough, got %v", gotPayload)
	}
	if gotPayload["title"] != "🔴 prod site · Service down" || gotPayload["body"] != "HTTP 503 · Service Unavailable\n11-15 06:13:20" {
		t.Fatalf("expected title/body, got %v", gotPayload)
	}

	mode = "bad"
	result, _ = notificationAttempt(context.Background(), channel, event)
	if result["ok"] != false || !strings.Contains(str(result, "error"), "device key not found") {
		t.Fatalf("expected logical failure, got %v", result)
	}
}
