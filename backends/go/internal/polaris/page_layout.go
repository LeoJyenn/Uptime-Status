package polaris

import "net/http"

const themeOptionsMaxBytes = 4 * 1024 * 1024

func themeOptionsSize(value any) int {
	return len(encode(value))
}

// Legacy documents lack a version. A digest binds their first conditional save
// to the observed content, even if an older client replaced it in the interim.
func panelRevision(stored Object) string {
	if revision := str(stored, "revision"); revision != "" {
		return revision
	}
	if stored == nil {
		return "initial"
	}
	return "legacy-" + digest(encode(stored["layouts"]))
}

func (a *App) panelLayoutRoutes() {
	a.route("GET /api/admin/panel-layouts", false, func(w http.ResponseWriter, r *http.Request) error {
		stored, err := a.store.get(r.Context(), "config", "admin_panel_layouts")
		if err != nil {
			return err
		}
		state := Object{"layouts": Object{}}
		if stored != nil {
			state["layouts"] = stored["layouts"]
		}
		if r.URL.Query().Get("versioned") == "1" {
			state["revision"] = panelRevision(stored)
		}
		respond(w, 200, state)
		return nil
	})
	a.route("PUT /api/admin/panel-layouts", false, func(w http.ResponseWriter, r *http.Request) error {
		input, err := body(r)
		if err != nil {
			return failure("invalid_panel_layout", 400)
		}
		_, versioned := input["revision"]
		expected := str(input, "revision")
		if (versioned || r.URL.Query().Get("versioned") == "1") && expected == "" {
			return failure("invalid_panel_layout", 400)
		}
		delete(input, "revision")
		layouts, err := validatePanelLayouts(input)
		if err != nil {
			return err
		}
		stored := Object{"layouts": layouts}
		err = a.store.mutateDomain(r.Context(), domainPresentation, func(t *transaction) error {
			current, err := t.get("config", "admin_panel_layouts")
			if err != nil {
				return err
			}
			if versioned {
				if expected != panelRevision(current) {
					return failure("presentation_conflict", 409)
				}
				stored["revision"] = token(16)
			} else if str(current, "revision") != "" {
				// Old clients cannot bypass a conditional writer.
				return failure("presentation_conflict", 409)
			}
			return t.put("config", "admin_panel_layouts", stored)
		})
		if err != nil {
			return err
		}
		respond(w, 200, stored)
		return nil
	})
}
