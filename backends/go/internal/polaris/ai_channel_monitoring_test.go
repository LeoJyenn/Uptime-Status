package polaris

import (
	"context"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func fixtureAINonStreamingRequest() Object {
	request := defaultAIRequest()
	request["stream"] = false
	return request
}

func TestAIChannelMonitoringDocumentMigration(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "legacy.db")
	store, err := OpenStore(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	legacy := []Object{
		{"id": "same-a", "channelId": "same", "intervalSec": 600, "enabled": false, "isPublic": true},
		{"id": "same-b", "channelId": "same", "intervalSec": 600, "enabled": false, "isPublic": true},
		{"id": "mixed-a", "channelId": "mixed", "intervalSec": 60, "enabled": true, "isPublic": true},
		{"id": "mixed-b", "channelId": "mixed", "intervalSec": 900, "enabled": false, "isPublic": false},
	}
	if err = store.mutate(ctx, func(tx *transaction) error {
		for _, id := range []string{"empty", "same", "mixed"} {
			if err := tx.put("ai_channel", id, Object{"id": id, "revision": "c", "checkRevision": "cc"}); err != nil {
				return err
			}
		}
		for _, m := range legacy {
			if err := tx.put("ai_model", str(m, "id"), m); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	store.Close()
	store, err = OpenStore(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for _, tc := range []struct {
		id              string
		interval        int64
		enabled, public bool
	}{{"empty", 300, true, false}, {"same", 600, false, true}} {
		c, err := store.get(ctx, "ai_channel", tc.id)
		if err != nil || integer(c, "intervalSec") != tc.interval || c["enabled"] != tc.enabled || c["isPublic"] != tc.public || c["checkRevision"] != "cc" {
			t.Fatal(c, err)
		}
	}
	c, _ := store.get(ctx, "ai_channel", "mixed")
	if aiMonitoringConfigured(c) || c["intervalSec"] != nil || c["enabled"] != nil || c["isPublic"] != nil {
		t.Fatal("mixed channel auto-promoted", c)
	}
	view := aiView("channels", c)
	if integer(view, "intervalSec") != 900 || view["enabled"] != false || view["isPublic"] != false || integer(object(view["monitoringMigration"]), "publicCount") != 1 {
		t.Fatal(view)
	}
	for _, m := range legacy {
		got, _ := store.get(ctx, "ai_model", str(m, "id"))
		if encode(got) != encode(m) {
			t.Fatal("legacy model mutated", got, m)
		}
	}
	before := encode(c)
	if err := store.migrateAIMonitoring(ctx); err != nil {
		t.Fatal(err)
	}
	c, _ = store.get(ctx, "ai_channel", "mixed")
	if encode(c) != before {
		t.Fatal("migration not idempotent", c)
	}
	// Removing the divergent model must not implicitly approve the remaining
	// public/enabled model after an administrator was asked to confirm.
	if err := store.mutate(ctx, func(tx *transaction) error { return tx.remove("ai_model", "mixed-b") }); err != nil {
		t.Fatal(err)
	}
	if err := store.migrateAIMonitoring(ctx); err != nil {
		t.Fatal(err)
	}
	c, _ = store.get(ctx, "ai_channel", "mixed")
	if aiMonitoringConfigured(c) {
		t.Fatal("pending migration auto-confirmed after delete")
	}
}

func channelMonitoringRequest(t *testing.T, s *testServer, method, path string, input Object, want int) Object {
	t.Helper()
	status, result := s.request(t, method, path, input, true)
	expectStatus(t, status, want, result)
	return result
}

func TestAIChannelMonitoringPendingPrivacyAndInheritance(t *testing.T) {
	s := newTestServer(t)
	ctx := context.Background()
	createChannel, _, _, _, _ := runtimeFixture(t, s)
	c := createChannel("Legacy mixed")
	id := str(c, "id")
	if err := s.app.store.mutate(ctx, func(tx *transaction) error {
		channel, err := tx.get("ai_channel", id)
		if err != nil {
			return err
		}
		for _, key := range aiMonitoringFields {
			delete(channel, key)
		}
		if err = tx.put("ai_channel", id, channel); err != nil {
			return err
		}
		for i, name := range []string{"public-old", "private-old"} {
			m := Object{"id": name, "name": name, "channelId": id, "modelId": name, "intervalSec": 60 + i*540, "enabled": i == 0, "isPublic": i == 0, "timeoutMs": 1000, "revision": "m", "checkRevision": "m", "request": Object{"stream": false, "prompt": "OK", "maxOutputTokens": 64}}
			if err = tx.put("ai_model", name, m); err != nil {
				return err
			}
			live := aiRuntimeEntry(m, channel, nil)
			live["checkedAt"], live["outcome"], live["total"], live["ok"] = time.Now().Unix(), "ok", 1, 1
			live["recent"] = []any{Object{"checkedAt": time.Now().Unix(), "outcome": "ok"}}
			if err = tx.put("ai_live", name, live); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	path := "/api/admin/ai/channels/" + id
	c = object(channelMonitoringRequest(t, s, "GET", path, nil, 200)["channel"])
	if integer(object(c["monitoringMigration"]), "modelCount") != 2 || c["isPublic"] != false {
		t.Fatal(c)
	}
	status, result := s.request(t, "GET", "/api/public/ai/models", nil, false)
	expectStatus(t, status, 200, result)
	rows := array(result["models"])
	if len(rows) != 1 || object(rows[0])["id"] != "public-old" {
		t.Fatal("pending privacy regression", result)
	}
	// All legacy monitoring input, including malformed data, is inert.
	m := object(channelMonitoringRequest(t, s, "POST", "/api/admin/ai/models", Object{"channelId": id, "name": "New pending", "modelId": "new-pending", "timeoutMs": 1000, "intervalSec": "bad", "enabled": true, "isPublic": true}, 201)["model"])
	if integer(m, "intervalSec") != 600 || m["enabled"] != false || m["isPublic"] != false {
		t.Fatal("new pending model not conservative", m)
	}
	partial := clone(c)
	delete(partial, "enabled")
	delete(partial, "isPublic")
	channelMonitoringRequest(t, s, "PUT", path, partial, 400)
	unrelated := clone(c)
	for _, key := range aiMonitoringFields {
		delete(unrelated, key)
	}
	unrelated["name"] = "Unrelated edit"
	c = object(channelMonitoringRequest(t, s, "PUT", path, unrelated, 200)["channel"])
	if c["monitoringMigration"] == nil {
		t.Fatal("unrelated edit confirmed migration")
	}
	confirm := clone(c)
	confirm["confirmMonitoringMigration"], confirm["intervalSec"], confirm["enabled"], confirm["isPublic"] = true, 300, false, false
	c = object(channelMonitoringRequest(t, s, "PUT", path, confirm, 200)["channel"])
	if c["monitoringMigration"] != nil {
		t.Fatal("confirmation did not finish", c)
	}
	models := array(channelMonitoringRequest(t, s, "GET", "/api/admin/ai/models", nil, 200)["models"])
	for _, raw := range models {
		m := object(raw)
		if integer(m, "intervalSec") != 300 || m["enabled"] != false || m["isPublic"] != false {
			t.Fatal("model override survived", m)
		}
	}
	status, result = s.request(t, "GET", "/api/public/ai/models", nil, false)
	expectStatus(t, status, 200, result)
	if len(array(result["models"])) != 0 {
		t.Fatal("private channel leaked legacy public history", result)
	}
	for _, suffix := range []string{"", "/history"} {
		status, result = s.request(t, "GET", "/api/public/ai/models/public-old"+suffix, nil, false)
		expectStatus(t, status, 404, result)
	}
	// Public is independent of scheduling: a paused channel may show retained
	// history, but never a new model which has not had a scheduled observation.
	c["isPublic"] = true
	c = object(channelMonitoringRequest(t, s, "PUT", path, c, 200)["channel"])
	status, result = s.request(t, "GET", "/api/public/ai/models", nil, false)
	expectStatus(t, status, 200, result)
	if len(array(result["models"])) != 2 {
		t.Fatal("paused public history missing", result)
	}
	for _, raw := range array(result["models"]) {
		if object(object(raw)["live"])["freshness"] != "paused" {
			t.Fatal(raw)
		}
	}
	status, result = s.request(t, "GET", "/api/public/ai/models/public-old/history", nil, false)
	expectStatus(t, status, 200, result)
}

func TestAIChannelMonitoringRuntimeLifecycle(t *testing.T) {
	s := newTestServer(t)
	ctx := context.Background()
	createChannel, _, force, _, _ := runtimeFixture(t, s)
	c := createChannel("Runtime inheritance")
	c["isPublic"] = true
	cpath := "/api/admin/ai/channels/" + str(c, "id")
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	m := object(channelMonitoringRequest(t, s, "POST", "/api/admin/ai/models", Object{"channelId": c["id"], "name": "Runtime", "modelId": "runtime", "timeoutMs": 1000, "request": Object{"stream": false, "prompt": "Reply OK.", "maxOutputTokens": 64, "expectedText": ""}, "enabled": false, "isPublic": false, "intervalSec": 86400}, 201)["model"])
	mpath := "/api/admin/ai/models/" + str(m, "id")
	if m["enabled"] != true || m["isPublic"] != true || integer(m, "intervalSec") != 300 {
		t.Fatal(m)
	}
	var calls atomic.Int64
	var mutate func()
	s.app.aiClient = &http.Client{Transport: aiRoundTrip(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if mutate != nil {
			fn := mutate
			mutate = nil
			fn()
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"choices":[{"message":{"content":"OK"}}]}`))}, nil
	})}
	s.app.aiCycle(ctx, true)
	live, _ := s.app.store.get(ctx, "ai_live", str(m, "id"))
	if calls.Load() != 1 || integer(live, "ok") != 1 {
		t.Fatal(calls.Load(), live)
	}
	oldLive := clone(live)
	oldChannel, _ := s.app.store.get(ctx, "ai_channel", str(c, "id"))
	c["intervalSec"] = 60
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	stored, _ := s.app.store.get(ctx, "ai_channel", str(c, "id"))
	live, _ = s.app.store.get(ctx, "ai_live", str(m, "id"))
	if stored["checkRevision"] != oldChannel["checkRevision"] || encode(live["recent"]) != encode(oldLive["recent"]) || integer(live, "total") != 1 || integer(live, "nextCheckAt") != integer(live, "lastAttemptAt")+60 {
		t.Fatal("interval edit destroyed live state", live)
	}
	c["enabled"] = false
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	force(str(m, "id"))
	s.app.aiCycle(ctx, true)
	if calls.Load() != 1 {
		t.Fatal("paused channel dispatched")
	}
	manual := channelMonitoringRequest(t, s, "POST", mpath+"/check", Object{"revision": m["revision"], "channelRevision": c["revision"], "confirmPaid": true}, 409)
	if manual["error"] != "ai_disabled" || calls.Load() != 1 {
		t.Fatal("paused manual check dispatched", manual)
	}
	// Legacy model update cannot resume, disclose, or change cadence.
	ignored := clone(m)
	ignored["enabled"], ignored["isPublic"], ignored["intervalSec"] = true, false, 86400
	m = object(channelMonitoringRequest(t, s, "PUT", mpath, ignored, 200)["model"])
	if m["enabled"] != false || m["isPublic"] != true || integer(m, "intervalSec") != 60 {
		t.Fatal("legacy fields effective", m)
	}
	c["enabled"] = true
	start := time.Now().Unix()
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	live, _ = s.app.store.get(ctx, "ai_live", str(m, "id"))
	if integer(live, "nextCheckAt") < start+60 {
		t.Fatal("resume catches up missed checks", live)
	}
	s.app.aiCycle(ctx, true)
	if calls.Load() != 1 {
		t.Fatal("resume dispatched before interval")
	}
	force(str(m, "id"))
	// Updating the channel while a request is in flight prevents the old result
	// from overwriting the paused schedule, counters or recent observations.
	mutate = func() {
		c["enabled"] = false
		c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	}
	s.app.aiCycle(ctx, true)
	live, _ = s.app.store.get(ctx, "ai_live", str(m, "id"))
	if calls.Load() != 2 || integer(live, "total") != 1 || encode(live["recent"]) != encode(oldLive["recent"]) {
		t.Fatal("in-flight result overwrote new configuration", live)
	}
	s.app.aiCycle(ctx, true)
	if calls.Load() != 2 {
		t.Fatal("paused channel dispatched after in-flight cancellation")
	}
	// A stale snapshot also fails the last dispatch guard, not merely commit.
	owner := "fixture-owner"
	_, err := s.app.store.claim(ctx, "ai-channel:"+str(c, "id"), owner, time.Now().Unix(), 90, true)
	if err != nil {
		t.Fatal(err)
	}
	model, _ := s.app.store.get(ctx, "ai_model", str(m, "id"))
	err = s.app.store.mutate(ctx, func(tx *transaction) error { return aiGuard(tx, model, oldChannel, owner) })
	if err == nil {
		t.Fatal("dispatch guard accepted stale or paused channel")
	}
	s.app.store.release(ctx, "ai-channel:"+str(c, "id"), owner, 0)
}

func TestAIChannelMonitoringTimeoutAndCooldown(t *testing.T) {
	s := newTestServer(t)
	ctx := context.Background()
	createChannel, _, _, _, _ := runtimeFixture(t, s)
	c := createChannel("Timeout checks")
	cpath := "/api/admin/ai/channels/" + str(c, "id")
	m := object(channelMonitoringRequest(t, s, "POST", "/api/admin/ai/models", Object{"channelId": c["id"], "name": "Long", "modelId": "long", "timeoutMs": 60000}, 201)["model"])
	c["intervalSec"] = 60
	channelMonitoringRequest(t, s, "PUT", cpath, c, 400)
	c["intervalSec"] = 61
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	stored, _ := s.app.store.get(ctx, "ai_channel", str(c, "id"))
	model, _ := s.app.store.get(ctx, "ai_model", str(m, "id"))
	now := time.Now().Unix()
	if err := s.app.store.mutate(ctx, func(tx *transaction) error {
		entry := aiRuntimeEntry(model, stored, nil)
		entry["lastAttemptAt"], entry["checkedAt"], entry["nextCheckAt"], entry["outcome"], entry["total"] = now, now, now+7200, "rate_limited", 1
		if err := tx.put("ai_live", str(m, "id"), entry); err != nil {
			return err
		}
		return tx.put("ai_cooldown", str(c, "id"), Object{"revision": stored["checkRevision"], "nextAllowedAt": now + 7200})
	}); err != nil {
		t.Fatal(err)
	}
	c["intervalSec"], c["enabled"], c["isPublic"] = 90, false, true
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	c["enabled"] = true
	c = object(channelMonitoringRequest(t, s, "PUT", cpath, c, 200)["channel"])
	entry, _ := s.app.store.get(ctx, "ai_live", str(m, "id"))
	cooldown, _ := s.app.store.get(ctx, "ai_cooldown", str(c, "id"))
	current, _ := s.app.store.get(ctx, "ai_channel", str(c, "id"))
	if integer(entry, "nextCheckAt") != now+7200 || integer(cooldown, "nextAllowedAt") != now+7200 || current["checkRevision"] != stored["checkRevision"] {
		t.Fatal("monitoring edit cleared cooldown", entry, cooldown)
	}
}
