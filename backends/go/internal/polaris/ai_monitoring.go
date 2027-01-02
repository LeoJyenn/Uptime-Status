package polaris

import (
	"context"
	"reflect"
	"sort"
)

var aiMonitoringFields = []string{"intervalSec", "enabled", "isPublic"}

func aiMonitoringConfigured(channel Object) bool {
	return channel["intervalSec"] != nil && channel["enabled"] != nil && channel["isPublic"] != nil
}

// Legacy model values are read only while a mixed channel awaits explicit
// confirmation. Once configured, the parent is the sole source of truth.
func aiEffectiveModel(model, channel Object) Object {
	result := clone(model)
	if aiMonitoringConfigured(channel) {
		for _, key := range aiMonitoringFields {
			result[key] = channel[key]
		}
	}
	return result
}

func aiMonitoringSummary(models []Object) (Object, Object, bool) {
	intervals := map[int64]bool{}
	enabled, public := 0, 0
	incomplete := false
	longest := int64(300)
	if len(models) > 0 {
		longest = 0
	}
	for _, model := range models {
		n, validNumber := aiStrictNumber(model["intervalSec"])
		_, validEnabled := model["enabled"].(bool)
		_, validPublic := model["isPublic"].(bool)
		if !validNumber || n < 60 || n > 86400 || n != float64(int64(n)) || !validEnabled || !validPublic {
			incomplete = true
		}
		interval := integer(model, "intervalSec")
		if interval <= 0 {
			interval = 300
		}
		intervals[interval] = true
		longest = max(longest, interval)
		if boolean(model["enabled"]) {
			enabled++
		}
		if boolean(model["isPublic"]) {
			public++
		}
	}
	sorted := []int64{}
	for interval := range intervals {
		sorted = append(sorted, interval)
	}
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	summary := Object{"modelCount": len(models), "intervals": sorted, "enabledCount": enabled, "publicCount": public}
	candidate := Object{"intervalSec": longest, "enabled": enabled == len(models), "isPublic": len(models) > 0 && public == len(models)}
	mixed := incomplete || len(intervals) > 1 || enabled > 0 && enabled < len(models) || public > 0 && public < len(models)
	return summary, candidate, mixed
}

// Go stores AI settings in documents, separately from the Worker's relational
// tables. Upgrade transactionally on open and before AI entry points, including
// documents brought in by an offline import. NULL settings never auto-confirm.
func (s *Store) migrateAIMonitoring(ctx context.Context) error {
	return s.mutateDomain(ctx, domainAI, func(tx *transaction) error {
		channels, err := tx.list("ai_channel")
		if err != nil {
			return err
		}
		var models []Object
		for _, channel := range channels {
			if aiMonitoringConfigured(channel) {
				continue
			}
			if models == nil {
				models, err = tx.list("ai_model")
				if err != nil {
					return err
				}
			}
			members := []Object{}
			for _, model := range models {
				if model["channelId"] == channel["id"] {
					members = append(members, model)
				}
			}
			summary, candidate, mixed := aiMonitoringSummary(members)
			next := clone(channel)
			if mixed || channel["monitoringMigration"] != nil {
				candidate["enabled"], candidate["isPublic"] = false, false
				for _, key := range aiMonitoringFields {
					next[key] = nil
				}
				next["monitoringMigration"], next["monitoringCandidate"] = summary, candidate
			} else {
				for _, key := range aiMonitoringFields {
					next[key] = candidate[key]
				}
				delete(next, "monitoringMigration")
				delete(next, "monitoringCandidate")
			}
			if !reflect.DeepEqual(channel, next) {
				if err := tx.put("ai_channel", str(channel, "id"), next); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

func aiChannelMonitoringView(channel Object) Object {
	if aiMonitoringConfigured(channel) {
		return channel
	}
	result := clone(channel)
	candidate := object(channel["monitoringCandidate"])
	if candidate == nil {
		_, candidate, _ = aiMonitoringSummary(nil)
	}
	for _, key := range aiMonitoringFields {
		result[key] = candidate[key]
	}
	return result
}

// Preserve observations, failure transitions and provider cooldown while moving
// the scheduling deadline. Resuming starts a new interval, never catches up.
func aiRescheduleMonitoring(tx *transaction, previous, channel Object, models []Object, now int64) error {
	cooldown, err := tx.get("ai_cooldown", str(channel, "id"))
	if err != nil {
		return err
	}
	for _, raw := range models {
		if raw["channelId"] != channel["id"] {
			continue
		}
		before, after := aiEffectiveModel(raw, previous), aiEffectiveModel(raw, channel)
		if reflect.DeepEqual(before["intervalSec"], after["intervalSec"]) && before["enabled"] == after["enabled"] {
			continue
		}
		live, err := tx.get("ai_live", str(raw, "id"))
		if err != nil {
			return err
		}
		if live == nil {
			continue
		}
		base := integer(live, "lastAttemptAt")
		if base <= 0 {
			base = integer(live, "checkedAt")
		}
		if !boolean(before["enabled"]) || !boolean(after["enabled"]) || base <= 0 {
			base = now
		}
		due := aiNextCheckAt(base, integer(after, "intervalSec"))
		// Keep model Retry-After as well as shared channel backoff.
		if aiRetryScope(str(live, "outcome")) != "" {
			due = max(due, integer(live, "nextCheckAt"))
		}
		if cooldown["revision"] == channel["checkRevision"] {
			due = max(due, integer(cooldown, "nextAllowedAt"))
		}
		live["nextCheckAt"] = due
		if err := tx.put("ai_live", str(raw, "id"), live); err != nil {
			return err
		}
	}
	return nil
}

func (a *App) ensureAIMonitoring(ctx context.Context) error {
	return a.store.migrateAIMonitoring(ctx)
}
