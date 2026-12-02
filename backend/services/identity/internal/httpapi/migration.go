package httpapi

import (
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/identity/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/identity/internal/service"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/httpx"
)

func (a *API) registerMigrationRoutes(mux *http.ServeMux, authMW func(http.Handler) http.Handler) {
	mux.HandleFunc("POST /v1/account-migrations", a.createMigration)
	mux.HandleFunc("GET /v1/account-migrations/claim/{token}", a.previewMigrationClaim)
	mux.HandleFunc("POST /v1/account-migrations/claim", a.claimMigration)

	admin := func(h http.HandlerFunc) http.Handler {
		return authMW(httpx.RequireSystemAdmin(h))
	}
	mux.Handle("GET /v1/admin/account-migrations", admin(a.adminListMigrations))
	mux.Handle("GET /v1/admin/account-migrations/{id}", admin(a.adminGetMigration))
	mux.Handle("POST /v1/admin/account-migrations/{id}/start", admin(a.adminStartMigration))
	mux.Handle("POST /v1/admin/account-migrations/{id}/handoff", admin(a.adminHandoffMigration))
	mux.Handle("POST /v1/admin/users/{id}/impersonate", admin(a.adminImpersonate))
}

func (a *API) createMigration(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SourceURL string `json:"source_url"`
		Comment   string `json:"comment"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation(httpx.DecodeJSONMessage(err)))
		return
	}
	dto, err := a.svc.CreateAccountMigration(r.Context(), service.CreateMigrationInput{
		SourceURL: req.SourceURL,
		Comment:   req.Comment,
		ClientIP:  clientIP(r),
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{
		"migration_id": dto.Migration.ID.String(),
		"amount_rub":   dto.Migration.AmountRub,
		"status":       dto.Migration.Status,
		"message":      "Заявка принята. Мы уведомим вас, когда перенос будет готов.",
	})
}

func (a *API) previewMigrationClaim(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(r.PathValue("token"))
	dto, err := a.svc.PreviewMigrationClaim(r.Context(), token)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	name := ""
	if dto.User != nil {
		name = dto.User.DisplayName
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"migration_id": dto.Migration.ID.String(),
		"status":       dto.Migration.Status,
		"display_name": name,
		"source_url":   dto.Migration.SourceURL,
	})
}

func (a *API) claimMigration(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token       string `json:"token"`
		Email       string `json:"email"`
		Password    string `json:"password"`
		DisplayName string `json:"display_name"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation(httpx.DecodeJSONMessage(err)))
		return
	}
	res, err := a.svc.ClaimAccountMigration(r.Context(), service.ClaimMigrationInput{
		Token:       req.Token,
		Email:       req.Email,
		Password:    req.Password,
		DisplayName: req.DisplayName,
		ClientIP:    clientIP(r),
		UserAgent:   r.UserAgent(),
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, authResp{
		AccessToken: res.AccessToken, RefreshToken: res.RefreshToken,
		AccessExpiresAt: res.AccessExp, RefreshExpiresAt: res.RefreshExp, User: toUserDTO(res.User),
	})
}

func (a *API) adminListMigrations(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, offset := httpx.ParsePage(q.Get("limit"), q.Get("offset"))
	items, total, err := a.svc.AdminListMigrations(r.Context(), q.Get("status"), limit, offset)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, m := range items {
		out = append(out, migrationDTO(m, nil, ""))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out, "total": total, "limit": limit, "offset": offset})
}

func (a *API) adminGetMigration(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid migration id"))
		return
	}
	dto, err := a.svc.AdminGetMigration(r.Context(), id)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, migrationDTO(dto.Migration, dto.User, ""))
}

func (a *API) adminStartMigration(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid migration id"))
		return
	}
	dto, err := a.svc.AdminStartMigration(r.Context(), claims.UserID, id)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, migrationDTO(dto.Migration, dto.User, ""))
}

func (a *API) adminHandoffMigration(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid migration id"))
		return
	}
	dto, claimURL, err := a.svc.AdminHandoffMigration(r.Context(), claims.UserID, id)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	body := migrationDTO(dto.Migration, dto.User, claimURL)
	httpx.JSON(w, http.StatusOK, body)
}

func (a *API) adminImpersonate(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid user id"))
		return
	}
	res, err := a.svc.AdminImpersonate(r.Context(), claims.UserID, id)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, authResp{
		AccessToken: res.AccessToken, RefreshToken: res.RefreshToken,
		AccessExpiresAt: res.AccessExp, RefreshExpiresAt: res.RefreshExp, User: toUserDTO(res.User),
	})
}

func migrationDTO(m domain.AccountMigration, user *domain.User, claimURL string) map[string]any {
	out := map[string]any{
		"id":            m.ID.String(),
		"status":        m.Status,
		"source_url":    m.SourceURL,
		"comment":       m.Comment,
		"amount_rub":    m.AmountRub,
		"draft_user_id": m.DraftUserID.String(),
		"admin_notes":   m.AdminNotes,
		"created_at":    m.CreatedAt,
		"updated_at":    m.UpdatedAt,
		"claimed_at":    m.ClaimedAt,
	}
	if m.StartedBy != nil {
		out["started_by"] = m.StartedBy.String()
	}
	if m.HandedOffBy != nil {
		out["handed_off_by"] = m.HandedOffBy.String()
	}
	if m.ClaimTokenExpiresAt != nil {
		out["claim_expires_at"] = m.ClaimTokenExpiresAt
	}
	if claimURL != "" {
		out["claim_url"] = claimURL
	}
	if user != nil {
		out["draft_user"] = adminUserDTO(*user, true)
	}
	return out
}
