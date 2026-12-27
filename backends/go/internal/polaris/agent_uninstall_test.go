package polaris

import (
	"context"
	"testing"
	"time"
)

func TestAgentUninstallCommand(t *testing.T) {
	s := newTestServer(t)
	ctx := context.Background()
	call := func(method, path string, body any, admin bool, want int) Object {
		t.Helper()
		status, result := s.request(t, method, path, body, admin)
		expectStatus(t, status, want, result)
		return result
	}
	agent := call("POST", "/api/admin/agents", Object{"name": "uninstall fixture"}, true, 201)
	id, token := str(agent, "id"), str(agent, "token")
	path := "/api/admin/agents/" + id + "/commands"
	order := Object{"action": "uninstall", "confirmAgentId": id}
	issue := func(status int) Object { return call("POST", path, order, true, status) }
	report := func(caps ...string) {
		params := Object{"name": "fixture", "cpu_cores": 1, "mem_total": 1024, "version": "0.3.0", "transport": "http", "report_interval_secs": 60, "capabilities": caps}
		call("POST", "/api/public/agent/push/"+token, Object{"method": "basicReport", "params": params}, false, 200)
	}
	poll := func() []any {
		return array(call("GET", "/api/public/agent/jobs/"+token, nil, false, 200)["commands"])
	}
	call("POST", path, order, false, 401)
	if result := issue(403); result["error"] != "commands_disabled" {
		t.Fatal(result)
	}
	call("PUT", "/api/admin/settings", Object{"security.allowAgentCommands": true}, true, 200)
	call("POST", path, Object{"action": "uninstall"}, true, 400)
	for _, confirm := range []any{nil, true, []string{id}, "other", id + " "} {
		result := call("POST", path, Object{"action": "uninstall", "confirmAgentId": confirm}, true, 400)
		if result["error"] != "uninstall_confirmation_required" {
			t.Fatal(result)
		}
	}
	for _, ids := range [][]string{{id}, {id, "other"}} {
		call("POST", "/api/admin/agents/batch-commands", Object{"action": "uninstall", "confirmAgentId": id, "ids": ids}, true, 400)
	}
	call("POST", path, Object{"action": "check_update"}, true, 400)
	for _, caps := range [][]string{{"commands"}, {"uninstall_v1"}, {"commands", "uninstall_v10"}} {
		report(caps...)
		if result := issue(409); result["error"] != "agent_unsupported" {
			t.Fatal(result)
		}
	}
	report("commands", "uninstall_v1")
	if result := issue(409); result["error"] != "agent_offline" {
		t.Fatal(result)
	}
	if rows := array(call("GET", path, nil, true, 200)["commands"]); len(rows) != 0 {
		t.Fatal("refused commands must not be queued", rows)
	}
	now := time.Now().Unix()
	call("POST", "/api/public/agent/push/"+token, Object{"method": "report", "params": reportParams(now)}, false, 200)
	removed := issue(200)
	report("commands")
	if leased := poll(); len(leased) != 0 {
		t.Fatal("capability removed before delivery", leased)
	}
	report("commands", "uninstall_v1")
	old, current := issue(200), issue(200)
	normal := call("POST", path, Object{"action": "restart"}, true, 200)
	age := func(cmd Object, seconds int64) {
		key := str(cmd, "id")
		row, err := s.app.store.get(ctx, "command", key)
		if err != nil || row == nil {
			t.Fatal(err, cmd)
		}
		row["queued_at"] = now - seconds
		if err := s.app.store.put(ctx, "command", key, row); err != nil {
			t.Fatal(err)
		}
	}
	age(old, 300)
	age(normal, 301)
	age(current, 240)
	leased := poll()
	if len(leased) != 2 || object(leased[0])["id"] != normal["id"] || object(leased[1])["id"] != current["id"] {
		t.Fatal(leased)
	}
	command := object(leased[1])
	if command["action"] != "uninstall" || integer(command, "lease_expires_at") != now+60 || len(poll()) != 0 {
		t.Fatal(command)
	}
	for _, cmd := range []Object{removed, old} {
		row, err := s.app.store.get(ctx, "command", str(cmd, "id"))
		if err != nil || row["state"] != "expired" {
			t.Fatal(err, row)
		}
	}
	ackPath := "/api/public/agent/commands/" + token + "/result"
	ack := Object{"id": current["id"], "lease_token": "wrong", "ok": true}
	call("POST", ackPath, ack, false, 409)
	ack["lease_token"] = command["lease_token"]
	for _, duplicate := range []bool{false, true} {
		result := call("POST", ackPath, ack, false, 200)
		if result["ok"] != true || result["duplicate"] != duplicate {
			t.Fatal(result)
		}
	}
}
