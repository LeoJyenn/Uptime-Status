package polaris

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestMonitorJumpURLSharedCases(t *testing.T) {
	raw, err := os.ReadFile("../../../../shared/monitor-jump-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases [][]any
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, test := range cases {
		got := monitorJumpURL(test[0])
		if (got != "") != test[1].(bool) {
			t.Errorf("URL %q: got %q, allowed=%v", test[0], got, test[1])
		}
		if got != "" && got != test[0] {
			t.Errorf("must reuse original URL: %q", got)
		}
	}
	for _, value := range []any{nil, "", "PRIVATE", true, 1, Object{}} {
		if monitorJumpVisibility(value) != "private" {
			t.Fatal("default must fail closed", value)
		}
	}
}

func TestMonitorJumpURLAuthority(t *testing.T) {
	for _, target := range []string{
		"https://%E4%BE%8B%E5%AD%90.%E6%B5%8B%E8%AF%95/",
		"https://%65xample.com/", "https://user%40name@example.com/",
		"https://user%3Asecret@example.com/", "https://example.com%40evil.test/",
		"https://example.com%2Fevil.test/", "https://[fe80::1%25eth0]/",
	} {
		if got := monitorJumpURL(target); got != "" {
			t.Errorf("encoded authority or credentials accepted: %q", got)
		}
	}
	for _, target := range []string{"https://例子.中国/状态", "https://example.com/a%20b", "https://example.com/a%40b"} {
		if got := monitorJumpURL(target); got != target {
			t.Errorf("safe literal IDN/path rejected: %q", target)
		}
	}
}

func TestMonitorJumpAPI(t *testing.T) { testMonitorJumpAPI(t, newTestServer(t)) }

func TestMonitorJumpPostgres(t *testing.T) {
	config := DefaultConfig()
	config.DataDir, config.DatabaseURL = t.TempDir(), setupPostgresFixture(t)
	config.AdminToken, config.SetupKey = "jump-admin", "jump-setup"
	s := openTestServer(t, config)
	code, result := s.request(t, "POST", "/api/auth/setup", Object{"credential": config.SetupKey, "username": "jump-owner", "password": "jump-session-secret"}, false)
	expectStatus(t, code, 200, result)
	// Remove the setup session before checking the anonymous gate.
	s.client.Jar = nil
	testMonitorJumpAPI(t, s)
}

func testMonitorJumpAPI(t *testing.T, s *testServer) {
	create := func(kind, target string, extra Object) (string, int64) {
		input := Object{"name": "Jump", "type": kind, "target": target}
		for k, v := range extra {
			input[k] = v
		}
		code, result := s.request(t, "POST", "/api/monitors", input, true)
		expectStatus(t, code, 201, result)
		id := str(result, "id")
		code, result = s.request(t, "GET", "/api/monitors/"+id, nil, true)
		expectStatus(t, code, 200, result)
		return id, integer(object(result["monitor"]), "num_id")
	}
	id, num := create("http", "https://example.com/private-path", nil)
	detailPath := "/api/public/monitors/" + strconv.FormatInt(num, 10)
	assertVisibility := func(visibility string, hasURL bool) {
		for _, path := range []string{"/api/public/status", "/api/public/monitors", detailPath} {
			code, result := s.request(t, "GET", path, nil, false)
			expectStatus(t, code, 200, result)
			encoded := encode(result)
			if !strings.Contains(encoded, `"jump_visibility":"`+visibility+`"`) || strings.Contains(encoded, `"jump_url":`) != hasURL {
				t.Fatal(path, "invalid jump projection", result)
			}
		}
	}
	assertVisibility("private", false)
	code, result := s.request(t, "GET", "/api/monitors/"+id, nil, true)
	expectStatus(t, code, 200, result)
	if str(object(result["monitor"]), "jump_url") != "https://example.com/private-path" {
		t.Fatal("admin missing eligible private link", result)
	}
	for _, bad := range []any{nil, true, 1, "PUBLIC", "", " public ", Object{}, []any{}} {
		for _, route := range []struct{ method, path string }{{"POST", "/api/monitors"}, {"PUT", "/api/monitors/" + id}} {
			code, result = s.request(t, route.method, route.path, Object{"name": "Bad", "type": "http", "target": "https://example.com", "jump_visibility": bad}, true)
			expectStatus(t, code, 400, result)
			if str(result, "error") != "jump_visibility_invalid" {
				t.Fatal(result)
			}
		}
	}
	before, loadErr := s.app.store.get(context.Background(), "monitor", id)
	if loadErr != nil {
		t.Fatal(loadErr)
	}
	version := sourceVersion(before, "fixture")
	if err := s.app.store.put(context.Background(), "live", id, Object{"st": 1, "ts": 123, "v": 42, "msg": "kept"}); err != nil {
		t.Fatal(err)
	}
	code, result = s.request(t, "PUT", "/api/monitors/"+id, Object{"jump_visibility": "public"}, true)
	expectStatus(t, code, 200, result)
	after, _ := s.app.store.get(context.Background(), "monitor", id)
	live, liveErr := s.app.store.get(context.Background(), "live", id)
	if liveErr != nil || str(live, "msg") != "kept" || sourceVersion(after, "fixture") != version {
		t.Fatal("visibility edit changed detection state/version", live, liveErr)
	}
	assertVisibility("public", true)
	code, result = s.request(t, "PUT", "/api/monitors/"+id, Object{"options_json": Object{"headers": Object{"X-Fixture": "kept"}}}, true)
	expectStatus(t, code, 200, result)
	saved, err := s.app.store.get(context.Background(), "monitor", id)
	if err != nil || str(options(saved), "jump_visibility") != "public" {
		t.Fatal("options replacement reset permission", saved, err)
	}
	assertVisibility("public", true)
	// The preceding real header edit correctly invalidated live; seed a fresh observation
	// before checking that injecting the legacy default leaves detection state intact.
	if err := s.app.store.put(context.Background(), "live", id, Object{"st": 1, "ts": 123, "v": 42, "msg": "kept"}); err != nil {
		t.Fatal(err)
	}
	// Legacy documents and unrelated options retain their original behavior.
	err = s.app.store.mutateDomain(context.Background(), domainInventory, func(tx *transaction) error {
		m, e := tx.get("monitor", id)
		if e != nil {
			return e
		}
		o := options(m)
		delete(o, "jump_visibility")
		m["options_json"] = encode(o)
		return tx.put("monitor", id, m)
	})
	if err != nil {
		t.Fatal(err)
	}
	assertVisibility("private", false)
	legacy, _ := s.app.store.get(context.Background(), "monitor", id)
	legacyVersion := sourceVersion(legacy, "fixture")
	code, result = s.request(t, "PUT", "/api/monitors/"+id, Object{"name": "Legacy first edit"}, true)
	expectStatus(t, code, 200, result)
	legacyEdited, _ := s.app.store.get(context.Background(), "monitor", id)
	legacyLive, _ := s.app.store.get(context.Background(), "live", id)
	if sourceVersion(legacyEdited, "fixture") != legacyVersion || str(legacyLive, "msg") != "kept" {
		t.Fatal("legacy private injection changed live/version", legacyLive)
	}
	code, result = s.request(t, "PUT", "/api/monitors/"+id, Object{"method": "POST"}, true)
	expectStatus(t, code, 200, result)
	realEdited, _ := s.app.store.get(context.Background(), "monitor", id)
	realLive, _ := s.app.store.get(context.Background(), "live", id)
	if sourceVersion(realEdited, "fixture") == legacyVersion || realLive != nil {
		t.Fatal("real detection edit did not invalidate state/version", realLive)
	}
	create("http", "https://user:secret@example.com/", Object{"jump_visibility": "public"})
	create("http", "https://example.com/?token=secret", Object{"jump_visibility": "public"})
	create("tcp", "example.com:443", Object{"jump_visibility": "public"})
	for _, path := range []string{"/api/public/status", "/api/public/monitors"} {
		code, result = s.request(t, "GET", path, nil, false)
		expectStatus(t, code, 200, result)
		if strings.Contains(encode(result), "secret") || strings.Contains(encode(result), `"jump_url":`) {
			t.Fatal("unsafe public jump payload", result)
		}
	}
	code, result = s.request(t, "GET", "/api/monitors/jump-links", nil, false)
	expectStatus(t, code, 401, result)
	req, _ := http.NewRequest("GET", s.server.URL+"/api/monitors/jump-links", nil)
	req.Header.Set("Authorization", "Bearer "+s.config.AdminToken)
	response, err := s.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var links Object
	if err = json.NewDecoder(response.Body).Decode(&links); err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 200 || response.Header.Get("Cache-Control") != "private, no-store" {
		t.Fatal(response.StatusCode, response.Header, links)
	}
	entries := array(links["links"])
	if len(entries) != 1 {
		t.Fatal("jump map must omit ineligible URLs", links)
	}
	row := object(entries[0])
	if len(row) != 3 || integer(row, "id") != num || str(row, "jump_visibility") != "private" || str(row, "jump_url") != "https://example.com/private-path" {
		t.Fatal("unsafe jump-map fields", row)
	}
}

func TestMonitorJumpPreservesProbeIdentity(t *testing.T) {
	m := Object{"id": "fixture", "type": "http", "target": "https://example.com", "options_json": `{"headers":{"X-Fixture":"kept"}}`}
	version := sourceVersion(m, "agent")
	target := encode(directMonitorTarget(m, "agent"))
	for _, visibility := range []string{"private", "public"} {
		o := options(m)
		o["jump_visibility"] = visibility
		m["options_json"] = encode(o)
		if sourceVersion(m, "agent") != version || encode(directMonitorTarget(m, "agent")) != target {
			t.Fatal("UI permission changed probe identity", m)
		}
	}
	o := options(m)
	o["headers"] = Object{"X-Fixture": "changed"}
	m["options_json"] = encode(o)
	if sourceVersion(m, "agent") == version {
		t.Fatal("real probe option edit must change source version")
	}
}

// Run the actual strict chain engine, not just monitor validation or projection.
func TestMonitorJumpStrictHTTPChainProbe(t *testing.T) {
	fixture := object(array(chainFixtures(t)["execution"])[0])
	if integer(fixture, "status") != 1 {
		t.Fatal("expected a successful chain fixture")
	}
	for _, visibility := range []string{"private", "public"} {
		t.Run(visibility, func(t *testing.T) {
			s := newTestServer(t)
			responses := array(fixture["responses"])
			client, hits := fixtureChainClient(t, responses)
			s.app.chainClient = client
			input := chainMonitorInput(clone(object(fixture["options"])))
			input["jump_visibility"] = visibility
			input["timeout_ms"] = fallback(fixture, "timeoutMs", 10000)
			code, result := s.request(t, "POST", "/api/monitors/check", input, true)
			expectStatus(t, code, 200, result)
			if result["status"] != fixture["status"] || result["message"] != fixture["message"] || *hits != len(responses) || len(array(result["steps"])) == 0 {
				t.Fatal("metadata broke strict on-demand chain probe", result, *hits)
			}
			code, result = s.request(t, "POST", "/api/monitors", input, true)
			expectStatus(t, code, 201, result)
			monitor, err := s.app.store.get(context.Background(), "monitor", str(result, "id"))
			if err != nil || str(options(monitor), "jump_visibility") != visibility {
				t.Fatal("metadata not persisted", monitor, err)
			}
			client, hits = fixtureChainClient(t, responses)
			s.app.chainClient = client
			probe := s.app.probe(context.Background(), monitor)
			if probe.Status != 1 || probe.Message != str(fixture, "message") || *hits != len(responses) || len(probe.Steps) == 0 {
				t.Fatal("metadata broke stored chain probe", probe, *hits)
			}
			// Only presentation metadata is ignored; strict validation remains strict.
			opts := options(monitor)
			opts["not_a_probe_option"] = true
			monitor["options_json"] = encode(opts)
			if bad := s.app.probe(context.Background(), monitor); bad.Status != 0 || bad.Message != "invalid HTTP chain configuration" || *hits != len(responses) {
				t.Fatal("unknown probe options must still be rejected before fetching", bad)
			}
		})
	}
}

func TestMonitorJumpQueuedProbeMetadata(t *testing.T) {
	s := newTestServer(t)
	ctx := context.Background()
	now := time.Now().Unix()
	agent := consensusAgents(t, s, now)[0]
	id := s.createMonitor(t, "http", "https://example.com/queued", Object{"check_source": Object{"type": "agent", "agent_id": agent["id"]}, "headers": Object{"X-Fixture": "kept"}})
	monitor, err := s.app.store.get(ctx, "monitor", id)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.app.scheduleAgentProbe(ctx, monitor); err != nil {
		t.Fatal(err)
	}
	// Pending tasks remain leasable after a display-only configuration edit.
	code, result := s.request(t, "PUT", "/api/monitors/"+id, Object{"jump_visibility": "public"}, true)
	expectStatus(t, code, 200, result)
	code, result = s.request(t, "GET", "/api/public/agent/jobs/"+str(agent, "token"), nil, false)
	expectStatus(t, code, 200, result)
	jobs := array(result["jobs"])
	if len(jobs) != 1 {
		t.Fatal("visibility edit invalidated pending task", result)
	}
	job := object(jobs[0])
	if _, present := object(job["options"])["jump_visibility"]; present {
		t.Fatal("presentation metadata leaked into agent options", job)
	}
	if str(object(object(job["options"])["headers"]), "X-Fixture") != "kept" {
		t.Fatal("real probe options were lost", job)
	}
	// Already-leased results must also remain acceptable after a visibility edit.
	code, result = s.request(t, "PUT", "/api/monitors/"+id, Object{"jump_visibility": "private"}, true)
	expectStatus(t, code, 200, result)
	body := Object{"run_id": job["run_id"], "lease_token": job["lease_token"], "observed_at": now, "status": 1, "status_code": 200, "latency_ms": 12, "message": "ok", "addons": Object{}}
	code, result = s.request(t, "POST", "/api/public/agent/results/"+str(agent, "token"), body, false)
	expectStatus(t, code, 200, result)
	if boolean(result["duplicate"]) || !boolean(result["ok"]) {
		t.Fatal("leased result was not accepted", result)
	}
	saved, err := s.app.store.get(ctx, "probe_job", str(job, "run_id"))
	if err != nil || str(saved, "state") != "completed" {
		t.Fatal("accepted result not persisted", saved, err)
	}
}
