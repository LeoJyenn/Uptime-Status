package polaris

import (
	"context"
	"testing"
	"time"
)

func TestAgentKeepalive(t *testing.T) {
	s := newTestServer(t)
	ctx := context.Background()
	const path = "/api/admin/agents/a/keepalive"
	const exchangePath = "/api/public/agent/config/fixture-token"
	put := func(kind string, doc Object) {
		t.Helper()
		if err := s.app.store.put(ctx, kind, "a", doc); err != nil {
			t.Fatal(err)
		}
	}
	put("agent", Object{"id": "a", "token": "fixture-token", "active": true})
	call := func(method, path string, input any, status int, admin bool) Object {
		t.Helper()
		code, out := s.request(t, method, path, input, admin)
		expectStatus(t, code, status, out)
		return out
	}
	set := func(on bool) {
		call("PUT", "/api/admin/settings", Object{"security.allowAgentCommands": on}, 200, true)
	}
	core := Object{"sample_interval_secs": 5, "report_interval_secs": 60, "include_nics": []string{}, "exclude_nics": []string{}, "include_mounts": []string{}, "exclude_mounts": []string{}, "auto_update": false, "collect_system_meta": false}
	installation := Object{"config_path": nil, "executable_path": nil, "service_tier": nil, "auto_update_supported": false}
	exchange := func(report any, status int) Object {
		t.Helper()
		return call("POST", exchangePath, Object{"config": core, "revision": nil, "installation": installation, "keepalive": report}, status, false)
	}
	save := func(config Object, revision any, status int) any {
		t.Helper()
		return call("PUT", path, Object{"config": config, "expected_revision": revision}, status, true)["revision"]
	}
	off := Object{"enabled": false, "mode": "smart", "target_centi": 1, "duration_secs": 0, "resume": false}
	on := Object{"enabled": true, "mode": "fixed", "target_centi": 200, "duration_secs": 1800, "resume": true}
	report := Object{"revision": nil, "config": off, "capacity_centi": 200, "running": false, "natural_centi": 3, "extra_centi": 0, "expires_at": nil, "error": nil}
	call("GET", path, nil, 401, false)
	call("PUT", path, Object{}, 401, false)
	exchange(nil, 200)
	if got := exchange(report, 200); got["keepalive_allowed"] != false || got["keepalive"] != nil {
		t.Fatal(got)
	}
	save(on, nil, 403)
	set(true)
	if got := exchange(report, 200); got["keepalive_allowed"] != nil {
		t.Fatal(got)
	}
	now := time.Now().Unix()
	live := Object{"reported_at": now, "capabilities": []string{"commands"}}
	put("machine", live)
	save(on, nil, 409)
	live["capabilities"] = []string{"commands", keepaliveCapability}
	put("machine", live)
	for key, bad := range (Object{"target_centi": 201, "duration_secs": 600, "mode": "manual", "enabled": 1, "resume": nil, "extra": true}) {
		invalid := clone(on)
		invalid[key] = bad
		save(invalid, nil, 400)
	}
	save(on, "invalid", 400)
	invalid := clone(report)
	invalid["revision"] = "invalid"
	exchange(invalid, 400)
	rev := save(on, nil, 200)
	save(off, nil, 409)
	state := call("GET", path, nil, 200, true)
	if len(state) != 5 || state["allowed"] != true || state["desired_revision"] != rev || encode(state["desired"]) != encode(on) || encode(state["reported"]) != encode(report) || integer(state, "reported_at") <= 0 {
		t.Fatal(state)
	}
	got := exchange(report, 200)
	delivery := object(got["keepalive"])
	if got["runtime_config"] != nil || got["keepalive_allowed"] != true || len(delivery) != 3 || delivery["revision"] != rev || integer(delivery, "issued_at") < now || encode(delivery["config"]) != encode(on) {
		t.Fatal(got)
	}
	report["revision"] = rev
	if got := exchange(report, 200); got["keepalive"] != nil {
		t.Fatal("replayed stopped revision", got)
	}
	rev = save(on, rev, 200)
	row, err := s.app.store.get(ctx, "agent_keepalive", "a")
	if err != nil {
		t.Fatal(err)
	}
	row["issued_at"] = now - 901
	put("agent_keepalive", row)
	if got := exchange(report, 200); got["keepalive"] != nil {
		t.Fatal("expired start", got)
	}
	if call("GET", path, nil, 200, true)["start_expired"] != true {
		t.Fatal("missing unacknowledged start timeout")
	}
	save(on, rev, 200)
	set(false)
	set(true)
	revoked := object(exchange(report, 200)["keepalive"])
	if object(revoked["config"])["enabled"] != false {
		t.Fatal("missed global disable", revoked)
	}
	live["reported_at"] = now - 4000
	put("machine", live)
	save(on, revoked["revision"], 409)
	stop := save(off, revoked["revision"], 200)
	if got := exchange(report, 200); object(got["keepalive"])["revision"] != stop {
		t.Fatal("offline stop", got)
	}
	call("DELETE", "/api/admin/agents/a", nil, 200, true)
	if row, err := s.app.store.get(ctx, "agent_keepalive", "a"); err != nil || row != nil {
		t.Fatal(row, err)
	}
}
