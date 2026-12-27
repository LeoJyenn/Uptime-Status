package polaris

import (
	"math"
	"net/http"
	"regexp"
	"time"
	"unicode/utf16"
)

const keepaliveCapability = "cpu_keepalive_v1"

var keepaliveRevision = regexp.MustCompile(`^[a-f0-9]{32}$`)

func supportsKeepalive(caps []string) bool {
	return contains(caps, "commands") && contains(caps, keepaliveCapability)
}

func validKeepaliveRevision(row Object, key string) bool {
	v, exists := row[key]
	return exists && (v == nil || keepaliveRevision.MatchString(str(row, key)))
}

func keepaliveInteger(v any, minimum float64) bool {
	n := number(v)
	return validNumber(v) && n >= minimum && n <= 9007199254740991 && n == math.Trunc(n)
}

func validKeepaliveConfig(c Object, capacity float64) bool {
	_, enabled := c["enabled"].(bool)
	_, resume := c["resume"].(bool)
	duration, ok := c["duration_secs"].(float64)
	return len(c) == 5 && enabled && resume && (c["mode"] == "smart" || c["mode"] == "fixed") &&
		keepaliveInteger(c["target_centi"], 1) && number(c["target_centi"]) <= capacity &&
		ok && (duration == 0 || duration == 1800 || duration == 3600 || duration == 21600)
}

func validKeepaliveReport(r Object) bool {
	_, running := r["running"].(bool)
	expires, hasExpiry := r["expires_at"]
	v, hasError := r["error"]
	message, text := v.(string)
	return len(r) == 8 && running && validKeepaliveRevision(r, "revision") && keepaliveInteger(r["capacity_centi"], 1) &&
		validKeepaliveConfig(object(r["config"]), number(r["capacity_centi"])) &&
		validNumber(r["natural_centi"]) && number(r["natural_centi"]) >= 0 && validNumber(r["extra_centi"]) && number(r["extra_centi"]) >= 0 &&
		hasExpiry && (expires == nil || keepaliveInteger(expires, 0)) && hasError && (v == nil || text && len(utf16.Encode([]rune(message))) <= 512)
}

func keepaliveOnline(agent, live Object, now int64) bool {
	online := agentOnline(live, now)
	return boolean(agent["active"]) && online != nil && *online
}

func (a *App) agentKeepalive(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ctx := r.PathValue("id"), r.Context()
	if r.Method == "GET" {
		agent, err := a.store.get(ctx, "agent", id)
		if err != nil {
			return err
		}
		if agent == nil {
			return failure("agent_not_found", 404)
		}
		settings, err := a.settings(ctx)
		if err != nil {
			return err
		}
		live, err := a.store.get(ctx, "machine", id)
		if err != nil {
			return err
		}
		row, err := a.store.get(ctx, "agent_keepalive", id)
		if err != nil {
			return err
		}
		allowed := settings["security.allowAgentCommands"] == true && supportsKeepalive(stringsOf(live["capabilities"]))
		state := Object{"reported": row["reported"], "reported_at": row["reported_at"], "desired": row["desired"], "desired_revision": row["desired_revision"], "allowed": allowed}
		if object(row["desired"])["enabled"] == true && row["desired_revision"] != object(row["reported"])["revision"] && time.Now().Unix()-integer(row, "issued_at") >= 900 {
			state["start_expired"] = true
		}
		respond(w, 200, state)
		return nil
	}
	b, err := body(r)
	if err != nil {
		return err
	}
	revision := token(16)
	err = a.store.mutateDomain(ctx, domainInventory, func(t *transaction) error {
		agent, err := t.get("agent", id)
		if err != nil {
			return err
		}
		if agent == nil {
			return failure("agent_not_found", 404)
		}
		settings, err := t.getForUpdate("config", "settings")
		if err != nil {
			return err
		}
		if settings["security.allowAgentCommands"] != true {
			return failure("commands_disabled", 403)
		}
		live, err := t.get("machine", id)
		if err != nil {
			return err
		}
		row, err := t.get("agent_keepalive", id)
		if err != nil {
			return err
		}
		report := object(row["reported"])
		if report == nil || !supportsKeepalive(stringsOf(live["capabilities"])) {
			return failure("agent_unsupported", 409)
		}
		config := object(b["config"])
		if len(b) != 2 || !validKeepaliveRevision(b, "expected_revision") || !validKeepaliveConfig(config, number(report["capacity_centi"])) {
			return failure("agent_config_invalid", 400)
		}
		now := time.Now().Unix()
		if config["enabled"] == true && !keepaliveOnline(agent, live, now) {
			return failure("agent_offline", 409)
		}
		if row["desired_revision"] != b["expected_revision"] {
			return failure("agent_config_conflict", 409)
		}
		row["desired"], row["desired_revision"], row["issued_at"] = config, revision, now
		return t.put("agent_keepalive", id, row)
	})
	if err != nil {
		return err
	}
	respond(w, 200, Object{"ok": true, "revision": revision})
	return nil
}

func (t *transaction) exchangeKeepalive(agent, live, report Object) (any, error) {
	id, now := str(agent, "id"), time.Now().Unix()
	row, err := t.getForUpdate("agent_keepalive", id)
	if err != nil {
		return nil, err
	}
	if row == nil {
		row = Object{"agent_id": id}
	}
	row["reported"], row["reported_at"] = report, now
	if err = t.put("agent_keepalive", id, row); err != nil {
		return nil, err
	}
	// Matching revisions are final, even if the timer expired or the agent restarted stopped.
	if row["desired_revision"] == nil || row["desired_revision"] == report["revision"] {
		return nil, nil
	}
	config := object(row["desired"])
	if config["enabled"] == true && (!keepaliveOnline(agent, live, now) || now-integer(row, "issued_at") >= 900 || number(config["target_centi"]) > number(report["capacity_centi"])) {
		return nil, nil
	}
	return Object{"revision": row["desired_revision"], "issued_at": row["issued_at"], "config": config}, nil
}

// Revoke starts transactionally even for agents missing the entire disabled interval.
func (t *transaction) saveCommandSettings(settings Object, revoke bool) error {
	if err := t.put("config", "settings", settings); err != nil || !revoke {
		return err
	}
	rows, err := t.list("agent_keepalive")
	if err != nil {
		return err
	}
	for _, snapshot := range rows {
		if object(snapshot["desired"])["enabled"] != true {
			continue
		}
		id := str(snapshot, "agent_id")
		// Lock and reread to avoid overwriting a simultaneous agent report.
		row, err := t.getForUpdate("agent_keepalive", id)
		if err != nil {
			return err
		}
		if row == nil {
			continue
		}
		object(row["desired"])["enabled"] = false
		row["desired_revision"], row["issued_at"] = token(16), time.Now().Unix()
		if err = t.put("agent_keepalive", id, row); err != nil {
			return err
		}
	}
	return nil
}
