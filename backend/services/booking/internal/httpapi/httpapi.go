package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/service"
	"github.com/zlobin/zlobin-beauty/backend/services/booking/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/httpx"
)

type API struct {
	svc           *service.Service
	log           *slog.Logger
	internalToken string
	gate          httpx.AccessGate
}

func New(svc *service.Service, log *slog.Logger, internalToken string) *API {
	return &API{svc: svc, log: log, internalToken: internalToken}
}

func (a *API) WithAccessGate(gate httpx.AccessGate) *API {
	a.gate = gate
	return a
}

func (a *API) Routes(mux *http.ServeMux, jwtSecret string) {
	auth := httpx.BearerAuthGated(jwtSecret, a.gate)
	mux.HandleFunc("GET /v1/internal/appointments", a.internalAppointments)
	mux.HandleFunc("GET /v1/internal/media/{id}/access", a.internalMediaAccess)
	mux.HandleFunc("GET /v1/internal/client-master-relationship", a.internalClientMasterRelationship)
	mux.HandleFunc("GET /v1/internal/branches/{branchID}/close-stats", a.internalBranchCloseStats)
	mux.HandleFunc("POST /v1/internal/branches/{branchID}/close", a.internalBranchClose)
	mux.Handle("PUT /v1/me/working-hours", auth(http.HandlerFunc(a.setHours)))
	mux.Handle("PUT /v1/calendar/working-hours", auth(http.HandlerFunc(a.setStaffHours)))
	mux.Handle("GET /v1/me/working-hours", auth(http.HandlerFunc(a.getHours)))
	mux.Handle("GET /v1/calendar/working-hours", auth(http.HandlerFunc(a.calendarHours)))
	mux.Handle("GET /v1/calendar/schedule-exceptions", auth(http.HandlerFunc(a.calendarExceptions)))
	mux.Handle("PUT /v1/me/schedule-exceptions", auth(http.HandlerFunc(a.putScheduleExceptions)))
	mux.Handle("PUT /v1/calendar/schedule-exceptions", auth(http.HandlerFunc(a.putStaffExceptions)))
	mux.Handle("GET /v1/me/schedule-exceptions", auth(http.HandlerFunc(a.getScheduleExceptions)))
	mux.Handle("DELETE /v1/me/schedule-exceptions", auth(http.HandlerFunc(a.deleteScheduleException)))
	mux.HandleFunc("GET /v1/masters/{masterUserID}/slots", a.slots)
	mux.Handle("POST /v1/appointments", auth(http.HandlerFunc(a.create)))
	mux.Handle("POST /v1/appointments/plans", auth(http.HandlerFunc(a.visitPlans)))
	mux.Handle("POST /v1/appointments/plans/confirm", auth(http.HandlerFunc(a.confirmVisitPlan)))
	mux.Handle("GET /v1/appointments/mine", auth(http.HandlerFunc(a.mine)))
	mux.Handle("GET /v1/calendar/appointments", auth(http.HandlerFunc(a.calendarAppointments)))
	mux.Handle("POST /v1/appointments/{id}/hide", auth(http.HandlerFunc(a.hideAppointment)))
	mux.Handle("POST /v1/appointments/{id}/unhide", auth(http.HandlerFunc(a.unhideAppointment)))
	mux.Handle("GET /v1/appointments/{id}", auth(http.HandlerFunc(a.get)))
	mux.Handle("GET /v1/appointments/{id}/group", auth(http.HandlerFunc(a.visitGroup)))
	mux.Handle("GET /v1/appointments/{id}/history", auth(http.HandlerFunc(a.history)))
	mux.Handle("POST /v1/appointments/{id}/confirm", auth(http.HandlerFunc(a.confirm)))
	mux.Handle("POST /v1/appointments/{id}/view-client-card", auth(http.HandlerFunc(a.viewClientCard)))
	mux.Handle("POST /v1/appointments/{id}/reject", auth(http.HandlerFunc(a.reject)))
	mux.Handle("POST /v1/appointments/{id}/cancel", auth(http.HandlerFunc(a.cancel)))
	mux.Handle("POST /v1/appointments/{id}/reschedule", auth(http.HandlerFunc(a.reschedule)))
	mux.Handle("GET /v1/appointments/{id}/reschedule-options", auth(http.HandlerFunc(a.rescheduleOptions)))
	mux.Handle("POST /v1/appointments/{id}/copy", auth(http.HandlerFunc(a.copyAppointment)))
	mux.Handle("POST /v1/appointments/{id}/start", auth(http.HandlerFunc(a.start)))
	mux.Handle("POST /v1/appointments/{id}/complete", auth(http.HandlerFunc(a.complete)))
	mux.Handle("GET /v1/appointments/{id}/scheme", auth(http.HandlerFunc(a.getScheme)))
	mux.Handle("GET /v1/appointments/{id}/scheme-template", auth(http.HandlerFunc(a.getSchemeTemplate)))
	mux.Handle("GET /v1/planner/blocks", auth(http.HandlerFunc(a.listPlannerBlocks)))
	mux.Handle("GET /v1/planner/titles", auth(http.HandlerFunc(a.plannerTitles)))
	mux.Handle("POST /v1/planner/blocks", auth(http.HandlerFunc(a.createPlannerBlock)))
	mux.Handle("PATCH /v1/planner/blocks/{id}", auth(http.HandlerFunc(a.movePlannerBlock)))
	mux.Handle("DELETE /v1/planner/blocks/{id}", auth(http.HandlerFunc(a.deletePlannerBlock)))
	mux.Handle("POST /v1/appointments/{id}/no-show", auth(http.HandlerFunc(a.noShow)))
	mux.Handle("GET /v1/appointments/{id}/photos", auth(http.HandlerFunc(a.listPhotos)))
	mux.Handle("POST /v1/appointments/{id}/photos", auth(http.HandlerFunc(a.addPhoto)))
	mux.Handle("DELETE /v1/appointments/{id}/photos/{photoID}", auth(http.HandlerFunc(a.deletePhoto)))
	mux.Handle("GET /v1/me/clients/{clientUserID}/auto-confirm", auth(http.HandlerFunc(a.getAutoConfirm)))
	mux.Handle("PUT /v1/me/clients/{clientUserID}/auto-confirm", auth(http.HandlerFunc(a.setAutoConfirm)))
	mux.Handle("GET /v1/me/clients/{clientUserID}/blacklist", auth(http.HandlerFunc(a.getBlacklistStatus)))
	mux.Handle("POST /v1/me/clients/{clientUserID}/unblock", auth(http.HandlerFunc(a.unblockClient)))
	mux.Handle("GET /v1/me/clients/{clientUserID}/repeat-options", auth(http.HandlerFunc(a.repeatOptions)))
	mux.Handle("GET /v1/appointments/{id}/repeat-preview", auth(http.HandlerFunc(a.repeatPreview)))
	a.registerReportRoutes(mux, auth)
	a.registerWorkModeRoutes(mux, auth)
	a.registerAdminRoutes(mux, auth)
}

func (a *API) internalBranchCloseStats(w http.ResponseWriter, r *http.Request) {
	if a.internalToken == "" || r.Header.Get("X-Internal-Token") != a.internalToken {
		httpx.WriteError(w, r, a.log, apperr.Unauthorized("invalid internal token"))
		return
	}
	branchID, err := uuid.Parse(r.PathValue("branchID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid branch id"))
		return
	}
	orgID, _ := uuid.Parse(r.URL.Query().Get("organization_id"))
	stats, err := a.svc.BranchCloseStats(r.Context(), branchID, orgID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, stats)
}

func (a *API) internalBranchClose(w http.ResponseWriter, r *http.Request) {
	if a.internalToken == "" || r.Header.Get("X-Internal-Token") != a.internalToken {
		httpx.WriteError(w, r, a.log, apperr.Unauthorized("invalid internal token"))
		return
	}
	branchID, err := uuid.Parse(r.PathValue("branchID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid branch id"))
		return
	}
	var req struct {
		OrganizationID string `json:"organization_id"`
		JobID          string `json:"job_id"`
		ContactPhone   string `json:"contact_phone"`
		ContactSource  string `json:"contact_source"`
		BranchName     string `json:"branch_name"`
		Reason         string `json:"reason"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	orgID, _ := uuid.Parse(req.OrganizationID)
	jobID, _ := uuid.Parse(req.JobID)
	out, err := a.svc.CloseBranch(r.Context(), branchID, service.BranchCloseInput{
		OrganizationID: orgID, JobID: jobID, ContactPhone: req.ContactPhone,
		ContactSource: req.ContactSource, BranchName: req.BranchName, Reason: req.Reason,
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	priv := make([]string, 0, len(out.PrivateMasterUserIDs))
	for _, id := range out.PrivateMasterUserIDs {
		priv = append(priv, id.String())
	}
	unlink := make([]string, 0, len(out.UnlinkMasterUserIDs))
	for _, id := range out.UnlinkMasterUserIDs {
		unlink = append(unlink, id.String())
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"cancelled_count":         out.CancelledCount,
		"private_master_user_ids": priv,
		"unlink_master_user_ids":  unlink,
		"chairs_deactivated":      out.ChairsDeactivated,
		"intervals_cleared":       out.IntervalsCleared,
		"occurrences_cancelled":   out.OccurrencesCancelled,
	})
}

func (a *API) internalAppointments(w http.ResponseWriter, r *http.Request) {
	if a.internalToken == "" || r.Header.Get("X-Internal-Token") != a.internalToken {
		httpx.WriteError(w, r, a.log, apperr.Unauthorized("invalid internal token"))
		return
	}
	orgID, err := uuid.Parse(r.URL.Query().Get("organization_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("organization_id is required"))
		return
	}
	fromStr := r.URL.Query().Get("from")
	toStr := r.URL.Query().Get("to")
	if fromStr == "" || toStr == "" {
		httpx.WriteError(w, r, a.log, apperr.Validation("from and to are required (RFC3339)"))
		return
	}
	from, err := time.Parse(time.RFC3339, fromStr)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid from timestamp"))
		return
	}
	to, err := time.Parse(time.RFC3339, toStr)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid to timestamp"))
		return
	}
	statuses := r.URL.Query()["status"]
	items, err := a.svc.ListOrgAppointmentsInRange(r.Context(), orgID, from, to, statuses)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": a.appointmentDTOs(r, items)})
}

func (a *API) internalClientMasterRelationship(w http.ResponseWriter, r *http.Request) {
	if a.internalToken == "" || r.Header.Get("X-Internal-Token") != a.internalToken {
		httpx.WriteError(w, r, a.log, apperr.Unauthorized("invalid internal token"))
		return
	}
	masterID, err := uuid.Parse(r.URL.Query().Get("master_user_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("master_user_id is required"))
		return
	}
	clientID, err := uuid.Parse(r.URL.Query().Get("client_user_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("client_user_id is required"))
		return
	}
	ok, err := a.svc.HasClientMasterAppointment(r.Context(), masterID, clientID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"related": ok})
}

func (a *API) setHours(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		Items []service.HoursInput `json:"items"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	hours, err := a.svc.SetWorkingHours(r.Context(), claims.UserID, req.Items)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(hours))
	for _, h := range hours {
		out = append(out, map[string]any{
			"weekday": h.Weekday, "start_minute": h.StartMinute, "end_minute": h.EndMinute,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) setStaffHours(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	orgID, err := uuid.Parse(r.URL.Query().Get("organization_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("organization_id is required"))
		return
	}
	masterID, err := uuid.Parse(r.URL.Query().Get("master_user_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("master_user_id is required"))
		return
	}
	var req struct {
		Items []service.HoursInput `json:"items"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	hours, err := a.svc.SetStaffWorkingHours(r.Context(), claims.UserID, orgID, masterID, req.Items)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	writeHours(w, hours)
}

func (a *API) getHours(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	hours, err := a.svc.GetWorkingHours(r.Context(), claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	writeHours(w, hours)
}

func (a *API) calendarHours(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	masterID := claims.UserID
	if v := r.URL.Query().Get("master_user_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid master_user_id"))
			return
		}
		masterID = id
	}
	var orgID uuid.UUID
	if v := r.URL.Query().Get("organization_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid organization_id"))
			return
		}
		orgID = id
	}
	hours, err := a.svc.CalendarWorkingHours(r.Context(), claims.UserID, orgID, masterID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	writeHours(w, hours)
}

func writeHours(w http.ResponseWriter, hours []domain.WorkingHours) {
	out := make([]map[string]any, 0, len(hours))
	for _, h := range hours {
		out = append(out, map[string]any{
			"weekday": h.Weekday, "start_minute": h.StartMinute, "end_minute": h.EndMinute,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) calendarExceptions(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	masterID := claims.UserID
	if v := r.URL.Query().Get("master_user_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid master_user_id"))
			return
		}
		masterID = id
	}
	var orgID uuid.UUID
	if v := r.URL.Query().Get("organization_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid organization_id"))
			return
		}
		orgID = id
	}
	now := time.Now().UTC()
	from := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 0, 60)
	if v := r.URL.Query().Get("from"); v != "" {
		t, err := time.Parse("2006-01-02", v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid from (YYYY-MM-DD)"))
			return
		}
		from = t
	}
	if v := r.URL.Query().Get("to"); v != "" {
		t, err := time.Parse("2006-01-02", v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid to (YYYY-MM-DD)"))
			return
		}
		to = t
	}
	items, err := a.svc.CalendarScheduleExceptions(r.Context(), claims.UserID, orgID, masterID, from, to)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, e := range items {
		out = append(out, scheduleExceptionDTO(e))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func scheduleExceptionDTO(e domain.ScheduleException) map[string]any {
	var start any
	var end any
	if e.StartMinute != nil {
		start = *e.StartMinute
	}
	if e.EndMinute != nil {
		end = *e.EndMinute
	}
	return map[string]any{
		"id": e.ID.String(), "day": e.Day.Format("2006-01-02"), "is_day_off": e.IsDayOff,
		"start_minute": start, "end_minute": end, "note": e.Note, "created_at": e.CreatedAt,
	}
}

func (a *API) putScheduleExceptions(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		Items []service.ScheduleExceptionInput `json:"items"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	items, err := a.svc.UpsertScheduleExceptions(r.Context(), claims.UserID, req.Items)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, e := range items {
		out = append(out, scheduleExceptionDTO(e))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) putStaffExceptions(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	orgID, err := uuid.Parse(r.URL.Query().Get("organization_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("organization_id is required"))
		return
	}
	masterID, err := uuid.Parse(r.URL.Query().Get("master_user_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("master_user_id is required"))
		return
	}
	var req struct {
		Items []service.ScheduleExceptionInput `json:"items"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	items, err := a.svc.UpsertStaffScheduleExceptions(r.Context(), claims.UserID, orgID, masterID, req.Items)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, e := range items {
		out = append(out, scheduleExceptionDTO(e))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) getScheduleExceptions(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	now := time.Now().UTC()
	from := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	to := from.AddDate(0, 0, 60)
	if v := r.URL.Query().Get("from"); v != "" {
		t, err := time.Parse("2006-01-02", v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid from (YYYY-MM-DD)"))
			return
		}
		from = t
	}
	if v := r.URL.Query().Get("to"); v != "" {
		t, err := time.Parse("2006-01-02", v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid to (YYYY-MM-DD)"))
			return
		}
		to = t
	}
	items, err := a.svc.ListScheduleExceptions(r.Context(), claims.UserID, from, to)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, e := range items {
		out = append(out, scheduleExceptionDTO(e))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) deleteScheduleException(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	dayStr := r.URL.Query().Get("day")
	if dayStr == "" {
		httpx.WriteError(w, r, a.log, apperr.Validation("day is required (YYYY-MM-DD)"))
		return
	}
	day, err := time.Parse("2006-01-02", dayStr)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid day (YYYY-MM-DD)"))
		return
	}
	if err := a.svc.DeleteScheduleException(r.Context(), claims.UserID, day); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) slots(w http.ResponseWriter, r *http.Request) {
	masterUserID, err := uuid.Parse(r.PathValue("masterUserID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid master user id"))
		return
	}
	dayStr := r.URL.Query().Get("date")
	if dayStr == "" {
		httpx.WriteError(w, r, a.log, apperr.Validation("date is required (YYYY-MM-DD)"))
		return
	}
	day, err := time.Parse("2006-01-02", dayStr)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid date"))
		return
	}
	duration := 60
	if v := r.URL.Query().Get("duration_minutes"); v != "" {
		var d int
		if _, err := parseInt(&d, v); err != nil || d <= 0 {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid duration_minutes"))
			return
		}
		duration = d
	}
	tz, err := a.svc.ResolveTimezone(r.Context(), masterUserID, r.URL.Query().Get("timezone"))
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	slots, err := a.svc.FreeSlots(r.Context(), masterUserID, day, duration, tz, uuid.Nil)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	busy, err := a.svc.DayBusy(r.Context(), masterUserID, day, tz)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"items":    slots,
		"busy":     busy,
		"timezone": tz, // IANA zone of the service location (not the client device)
	})
}

func parseInt(dst *int, s string) (int, error) {
	var n int
	for _, ch := range s {
		if ch < '0' || ch > '9' {
			return 0, apperr.Validation("not an int")
		}
		n = n*10 + int(ch-'0')
	}
	*dst = n
	return n, nil
}

func (a *API) create(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		MasterID       string    `json:"master_id"`
		ServiceID      string    `json:"service_id"`
		StartsAt       time.Time `json:"starts_at"`
		OccurrenceID   string    `json:"occurrence_id"`
		DistrictID     string    `json:"district_id"`
		ClientUserID   string    `json:"client_user_id"`
		BookedForNote  string    `json:"booked_for_note"`
		BookedForOther bool      `json:"booked_for_other"`
		Source         string    `json:"source"`
		CompleteNow    bool      `json:"complete_now"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	masterID, err := uuid.Parse(req.MasterID)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid master_id"))
		return
	}
	serviceID, err := uuid.Parse(req.ServiceID)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid service_id"))
		return
	}
	var occurrenceID *uuid.UUID
	if strings.TrimSpace(req.OccurrenceID) != "" {
		oid, err := uuid.Parse(req.OccurrenceID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid occurrence_id"))
			return
		}
		occurrenceID = &oid
	}
	var districtID *uuid.UUID
	if strings.TrimSpace(req.DistrictID) != "" {
		did, err := uuid.Parse(req.DistrictID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid district_id"))
			return
		}
		districtID = &did
	}
	clientID := claims.UserID
	if strings.TrimSpace(req.ClientUserID) != "" {
		cid, err := uuid.Parse(req.ClientUserID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid client_user_id"))
			return
		}
		clientID = cid
	}
	bookedForNote := strings.TrimSpace(req.BookedForNote)
	if req.BookedForOther && bookedForNote == "" {
		httpx.WriteError(w, r, a.log, apperr.Validation("booked_for_note is required when booking for someone else"))
		return
	}
	source := strings.TrimSpace(req.Source)
	if source == "manual_entry" && req.CompleteNow && strings.TrimSpace(req.ClientUserID) == "" {
		httpx.WriteError(w, r, a.log, apperr.Validation("client_user_id is required for manual entry"))
		return
	}
	aapt, err := a.svc.Create(r.Context(), service.CreateInput{
		ClientUserID: clientID, ActorUserID: claims.UserID, MasterID: masterID, ServiceID: serviceID, StartsAt: req.StartsAt,
		OccurrenceID: occurrenceID, IdempotencyKey: strings.TrimSpace(r.Header.Get("Idempotency-Key")),
		DistrictID: districtID, BookedForNote: bookedForNote, Source: source, CompleteNow: req.CompleteNow,
	})
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, appointmentDTO(*aapt))
}

func (a *API) mine(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	role := r.URL.Query().Get("role")
	if role == "" {
		role = "client"
	}
	var fromPtr, toPtr *time.Time
	if v := r.URL.Query().Get("from"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("from must be RFC3339"))
			return
		}
		fromPtr = &t
	}
	if v := r.URL.Query().Get("to"); v != "" {
		t, err := time.Parse(time.RFC3339, v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("to must be RFC3339"))
			return
		}
		toPtr = &t
	}
	if (fromPtr == nil) != (toPtr == nil) {
		httpx.WriteError(w, r, a.log, apperr.Validation("from and to must be provided together"))
		return
	}
	hiddenOnly := false
	if v := strings.TrimSpace(r.URL.Query().Get("hidden")); v == "1" || strings.EqualFold(v, "true") {
		hiddenOnly = true
	}
	items, err := a.svc.ListMine(r.Context(), claims.UserID, role, fromPtr, toPtr, hiddenOnly, r.URL.Query().Get("status"))
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := a.appointmentDTOs(r, items)
	if role == "master" {
		for i := range items {
			a.enrichMasterAppointmentFlags(r, out[i], items[i], claims.UserID)
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) hideAppointment(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	if err := a.svc.HideAppointment(r.Context(), id, claims.UserID); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) unhideAppointment(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	if err := a.svc.UnhideAppointment(r.Context(), id, claims.UserID); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) calendarAppointments(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	orgID, err := uuid.Parse(r.URL.Query().Get("organization_id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("organization_id is required"))
		return
	}
	from, err := time.Parse(time.RFC3339, r.URL.Query().Get("from"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("from must be RFC3339"))
		return
	}
	to, err := time.Parse(time.RFC3339, r.URL.Query().Get("to"))
	if err != nil || !to.After(from) {
		httpx.WriteError(w, r, a.log, apperr.Validation("to must be RFC3339 and after from"))
		return
	}
	var branchID *uuid.UUID
	if raw := strings.TrimSpace(r.URL.Query().Get("branch_id")); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("branch_id must be a UUID"))
			return
		}
		branchID = &id
	}
	items, err := a.svc.ListOrgCalendar(r.Context(), claims.UserID, orgID, from, to, branchID, r.URL.Query().Get("status"))
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": a.appointmentDTOs(r, items)})
}

func (a *API) get(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	item, err := a.svc.Get(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	dto := a.namedAppointment(r, *item)
	if hidden, herr := a.svc.IsHiddenForUser(r.Context(), id, claims.UserID); herr == nil {
		dto["hidden_for_me"] = hidden
	}
	a.enrichMasterAppointmentFlags(r, dto, *item, claims.UserID)
	httpx.JSON(w, http.StatusOK, dto)
}

func (a *API) confirm(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	item, err := a.svc.Confirm(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) viewClientCard(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	cardID, err := a.svc.ViewClientCard(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"client_card_id":     cardID.String(),
		"client_card_viewed": true,
		"appointment_id":     id.String(),
	})
}

func (a *API) enrichMasterAppointmentFlags(r *http.Request, dto map[string]any, item domain.Appointment, actor uuid.UUID) {
	viewed, requires, allergy, first := a.svc.AppointmentMasterFlags(r.Context(), item, actor)
	if item.MasterUserID != actor {
		return
	}
	dto["client_card_viewed"] = viewed
	dto["requires_client_card_view"] = requires
	dto["allergy_test_recommended"] = allergy
	dto["first_visit_with_master"] = first
}

func (a *API) reject(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	_ = httpx.DecodeJSON(r, &req)
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = "Отклонено мастером"
	}
	item, err := a.svc.Cancel(r.Context(), id, claims.UserID, reason)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) getAutoConfirm(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	clientID, err := uuid.Parse(r.PathValue("clientUserID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid client user id"))
		return
	}
	auto, err := a.svc.GetClientAutoConfirm(r.Context(), claims.UserID, clientID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"master_user_id": claims.UserID.String(),
		"client_user_id": clientID.String(),
		"auto_confirm":   auto,
	})
}

func (a *API) repeatOptions(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	clientID, err := uuid.Parse(r.PathValue("clientUserID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid client user id"))
		return
	}
	var preferred uuid.UUID
	if v := strings.TrimSpace(r.URL.Query().Get("service_id")); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid service_id"))
			return
		}
		preferred = id
	}
	item, err := a.svc.RepeatOptions(r.Context(), claims.UserID, clientID, preferred)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"item": repeatPreviewDTO(item)})
}

func (a *API) repeatPreview(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	item, err := a.svc.RepeatPreview(r.Context(), claims.UserID, id)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, repeatPreviewDTO(item))
}

func repeatPreviewDTO(p *service.RepeatPreview) map[string]any {
	if p == nil {
		return nil
	}
	reqs := make([]map[string]any, 0, len(p.Requirements))
	for _, r := range p.Requirements {
		row := map[string]any{
			"product_id": r.ProductID.String(), "product_name": r.ProductName, "brand": r.Brand, "unit": r.Unit,
			"required_qty": r.RequiredQty, "on_hand": r.OnHand, "reserved": r.Reserved,
			"available_qty": r.AvailableQty, "incoming_qty": r.IncomingQty,
			"shortage_qty": r.ShortageQty, "status": r.Status, "orderable": r.Orderable,
		}
		if r.ExpectedAt != nil {
			row["expected_at"] = *r.ExpectedAt
		}
		reqs = append(reqs, row)
	}
	comps := make([]map[string]any, 0, len(p.Components))
	for _, c := range p.Components {
		comps = append(comps, map[string]any{"name": c.Name, "brand": c.Brand, "qty": c.Qty, "unit": c.Unit})
	}
	out := map[string]any{
		"can_repeat":            p.CanRepeat,
		"availability_status":   p.AvailabilityStatus,
		"source_appointment_id": p.SourceAppointmentID.String(),
		"organization_id":       p.OrganizationID.String(),
		"service_id":            p.ServiceID.String(),
		"service":               p.ServiceName,
		"date":                  p.StartsAt,
		"formula_hidden":        p.FormulaHidden,
		"scheme_hidden":         p.SchemeHidden,
		"requirements":          reqs,
		"components":            comps,
	}
	if p.HiddenReason != "" {
		out["hidden_reason"] = p.HiddenReason
	}
	if !p.SchemeHidden {
		out["technique"] = p.Technique
		out["notes"] = p.Notes
	}
	return out
}

func (a *API) setAutoConfirm(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	clientID, err := uuid.Parse(r.PathValue("clientUserID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid client user id"))
		return
	}
	var req struct {
		AutoConfirm bool `json:"auto_confirm"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	if err := a.svc.SetClientAutoConfirm(r.Context(), claims.UserID, clientID, req.AutoConfirm); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"master_user_id": claims.UserID.String(),
		"client_user_id": clientID.String(),
		"auto_confirm":   req.AutoConfirm,
	})
}

func (a *API) unblockClient(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	clientID, err := uuid.Parse(r.PathValue("clientUserID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid client id"))
		return
	}
	if err := a.svc.UnblockClient(r.Context(), claims.UserID, clientID); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"unblocked": true})
}

func (a *API) getBlacklistStatus(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	clientID, err := uuid.Parse(r.PathValue("clientUserID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid client id"))
		return
	}
	blocked, noShows, err := a.svc.ClientBlacklistStatus(r.Context(), claims.UserID, clientID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"blocked":       blocked,
		"no_show_count": noShows,
	})
}

func (a *API) cancel(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	item, err := a.svc.Cancel(r.Context(), id, claims.UserID, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) reschedule(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		StartsAt        time.Time `json:"starts_at"`
		DurationMinutes *int      `json:"duration_minutes"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	item, err := a.svc.Reschedule(r.Context(), id, claims.UserID, req.StartsAt, req.DurationMinutes)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) copyAppointment(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Targets  []service.CopyTarget `json:"targets"`
		StartsAt *time.Time           `json:"starts_at"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	targets := req.Targets
	if len(targets) == 0 && req.StartsAt != nil {
		targets = []service.CopyTarget{{StartsAt: *req.StartsAt}}
	}
	out, err := a.svc.CopyAppointment(r.Context(), id, claims.UserID, targets)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	errItems := make([]map[string]any, 0, len(out.Errors))
	for _, e := range out.Errors {
		item := map[string]any{"starts_at": e.StartsAt}
		if ae, ok := apperr.As(e.Err); ok {
			item["error"] = map[string]any{"code": string(ae.Code), "message": ae.Message}
		} else {
			item["error"] = map[string]any{"code": string(apperr.CodeInternal), "message": "internal error"}
		}
		errItems = append(errItems, item)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"items":  a.appointmentDTOs(r, out.Items),
		"errors": errItems,
	})
}

func (a *API) rescheduleOptions(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	limit := service.DefaultRescheduleLimit
	if v := r.URL.Query().Get("limit"); v != "" {
		if _, err := parseInt(&limit, v); err != nil || limit <= 0 {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid limit"))
			return
		}
	}
	out, err := a.svc.RescheduleOptions(r.Context(), id, claims.UserID, limit)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	items := make([]map[string]any, 0, len(out.Items))
	for _, slot := range out.Items {
		items = append(items, map[string]any{
			"starts_at": slot.StartsAt,
			"ends_at":   slot.EndsAt,
			"work_mode": slot.WorkMode,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"timezone":            out.Timezone,
		"horizon_days":        out.HorizonDays,
		"has_more":            out.HasMore,
		"master_display_name": out.MasterDisplayName,
		"appointment":         appointmentDTO(*out.Appointment),
		"items":               items,
	})
}

func (a *API) visitPlans(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		ServiceIDs []string `json:"service_ids"`
		Order      []string `json:"order"`
		From       string   `json:"from"`
		Limit      int      `json:"limit"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	in := service.VisitPlanRequest{Limit: req.Limit}
	for _, raw := range req.ServiceIDs {
		id, err := uuid.Parse(raw)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid service_ids"))
			return
		}
		in.ServiceIDs = append(in.ServiceIDs, id)
	}
	for _, raw := range req.Order {
		id, err := uuid.Parse(raw)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid order"))
			return
		}
		in.Order = append(in.Order, id)
	}
	if strings.TrimSpace(req.From) != "" {
		day, err := time.Parse("2006-01-02", req.From)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid from (YYYY-MM-DD)"))
			return
		}
		in.From = day
	}
	out, err := a.svc.PlanVisit(r.Context(), claims.UserID, in)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	items := make([]map[string]any, 0, len(out.Items))
	for _, p := range out.Items {
		items = append(items, visitPlanDTO(p))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"timezone":          out.Timezone,
		"total_price_minor": out.TotalPriceMinor,
		"currency":          out.Currency,
		"recommended_order": uuidStrings(out.RecommendedOrder),
		"order_warning":     out.OrderWarning,
		"horizon_days":      out.HorizonDays,
		"items":             items,
	})
}

func (a *API) confirmVisitPlan(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		Legs []struct {
			ServiceID string    `json:"service_id"`
			MasterID  string    `json:"master_id"`
			StartsAt  time.Time `json:"starts_at"`
		} `json:"legs"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	in := service.ConfirmVisitPlanInput{
		ActorUserID: claims.UserID, ClientUserID: claims.UserID,
		IdempotencyKey: r.Header.Get("Idempotency-Key"),
	}
	for _, leg := range req.Legs {
		sid, err := uuid.Parse(leg.ServiceID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid service_id"))
			return
		}
		mid, err := uuid.Parse(leg.MasterID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid master_id"))
			return
		}
		in.Legs = append(in.Legs, service.ConfirmLeg{ServiceID: sid, MasterID: mid, StartsAt: leg.StartsAt})
	}
	items, err := a.svc.ConfirmVisitPlan(r.Context(), in)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	if len(items) == 0 {
		httpx.WriteError(w, r, a.log, apperr.ConflictCode(apperr.CodeBookingPlanUnavailable, "plan could not be confirmed"))
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, it := range items {
		out = append(out, appointmentDTO(it))
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"items": out, "visit_group_id": uuidOrNil(items[0].VisitGroupID)})
}

func (a *API) visitGroup(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListVisitGroup(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, it := range items {
		out = append(out, appointmentDTO(it))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func visitPlanDTO(p service.VisitPlan) map[string]any {
	legs := make([]map[string]any, 0, len(p.Legs))
	for _, l := range p.Legs {
		legs = append(legs, map[string]any{
			"service_id":          l.ServiceID.String(),
			"service_name":        l.ServiceName,
			"master_id":           l.MasterID.String(),
			"master_user_id":      l.MasterUserID.String(),
			"master_display_name": l.MasterDisplayName,
			"starts_at":           l.StartsAt,
			"ends_at":             l.EndsAt,
			"duration_minutes":    l.DurationMinutes,
			"price_minor":         l.PriceMinor,
			"currency":            l.Currency,
			"work_mode":           l.WorkMode,
		})
	}
	return map[string]any{
		"starts_at":     p.StartsAt,
		"ends_at":       p.EndsAt,
		"wait_minutes":  p.WaitMinutes,
		"total_minutes": p.TotalMinutes,
		"same_master":   p.SameMaster,
		"reason":        p.Reason,
		"legs":          legs,
	}
}

func uuidStrings(ids []uuid.UUID) []string {
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, id.String())
	}
	return out
}

func (a *API) start(w http.ResponseWriter, r *http.Request) {
	a.simpleAction(w, r, a.svc.Start)
}

func (a *API) complete(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Technique      string `json:"technique"`
		Notes          string `json:"notes"`
		Skipped        bool   `json:"skipped"`
		OmitFormula    bool   `json:"omit_formula"`
		CategoryFields any    `json:"category_fields"`
		Components     []struct {
			Name       string `json:"name"`
			Brand      string `json:"brand"`
			Qty        string `json:"qty"`
			Unit       string `json:"unit"`
			Proportion string `json:"proportion"`
			Notes      string `json:"notes"`
		} `json:"components"`
	}
	_ = httpx.DecodeJSON(r, &req)
	scheme := &service.VisitSchemeInput{Technique: req.Technique, Notes: req.Notes, Skipped: req.Skipped, OmitFormula: req.OmitFormula}
	if req.CategoryFields != nil {
		if b, err := json.Marshal(req.CategoryFields); err == nil {
			scheme.CategoryFields = b
		}
	}
	for _, c := range req.Components {
		scheme.Components = append(scheme.Components, store.SchemeComponent{
			Name: c.Name, Brand: c.Brand, Qty: c.Qty, Unit: c.Unit, Proportion: c.Proportion, Notes: c.Notes,
		})
	}
	item, err := a.svc.CompleteVisit(r.Context(), id, claims.UserID, scheme)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) getScheme(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	item, err := a.svc.GetVisitScheme(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	if item == nil || !item.Exists {
		httpx.JSON(w, http.StatusOK, map[string]any{"appointment_id": id.String(), "exists": false})
		return
	}
	comps := make([]map[string]any, 0, len(item.Components))
	for _, c := range item.Components {
		comps = append(comps, map[string]any{
			"name": c.Name, "brand": c.Brand, "qty": c.Qty, "unit": c.Unit, "proportion": c.Proportion, "notes": c.Notes,
		})
	}
	fields := any(item.CategoryFields)
	if len(item.CategoryFields) == 0 {
		fields = map[string]any{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"appointment_id": item.AppointmentID.String(), "exists": true,
		"technique": item.Technique, "notes": item.Notes, "skipped": item.Skipped,
		"omit_formula": item.OmitFormula, "details_redacted": item.DetailsRedacted, "formula_redacted": item.FormulaRedacted,
		"category_fields": fields, "components": comps,
		"template_id": item.TemplateID, "template_version": item.TemplateVersion,
	})
}

func (a *API) getSchemeTemplate(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	tmpl, err := a.svc.GetSchemeTemplateForAppointment(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	if tmpl == nil {
		httpx.JSON(w, http.StatusOK, map[string]any{"exists": false})
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"exists": true, "id": tmpl.ID, "category_key": tmpl.CategoryKey,
		"version": tmpl.Version, "name": tmpl.Name, "fields": tmpl.Fields,
	})
}

func (a *API) noShow(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	_ = httpx.DecodeJSON(r, &req)
	item, err := a.svc.NoShow(r.Context(), id, claims.UserID, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) history(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.History(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, h := range items {
		var from any
		if h.FromStatus != nil {
			from = *h.FromStatus
		}
		out = append(out, map[string]any{
			"from_status": from, "to_status": h.ToStatus, "reason": h.Reason, "created_at": h.CreatedAt,
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) simpleAction(w http.ResponseWriter, r *http.Request, fn func(context.Context, uuid.UUID, uuid.UUID) (*domain.Appointment, error)) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	item, err := fn(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, appointmentDTO(*item))
}

func (a *API) namedAppointment(r *http.Request, item domain.Appointment) map[string]any {
	names := a.svc.DirectoryNames(r.Context(), []uuid.UUID{item.ClientUserID, item.MasterUserID})
	return appointmentDTOWithNames(item, names)
}

func (a *API) appointmentDTOs(r *http.Request, items []domain.Appointment) []map[string]any {
	ids := make([]uuid.UUID, 0, len(items)*2)
	for _, item := range items {
		ids = append(ids, item.ClientUserID, item.MasterUserID)
	}
	names := a.svc.DirectoryNames(r.Context(), ids)
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		out = append(out, appointmentDTOWithNames(item, names))
	}
	return out
}

func appointmentDTOWithNames(a domain.Appointment, names map[string]string) map[string]any {
	dto := appointmentDTO(a)
	if names == nil {
		return dto
	}
	if n := names[a.ClientUserID.String()]; n != "" {
		dto["client_display_name"] = n
	}
	if n := names[a.MasterUserID.String()]; n != "" {
		dto["master_display_name"] = n
	}
	return dto
}

func appointmentDTO(a domain.Appointment) map[string]any {
	var occ any
	if a.OccurrenceID != nil {
		occ = a.OccurrenceID.String()
	}
	mode := a.BookingMode
	if mode == "" {
		mode = domain.BookingModeFlexible
	}
	return map[string]any{
		"id": a.ID.String(), "organization_id": a.OrganizationID.String(), "branch_id": a.BranchID.String(),
		"master_user_id": a.MasterUserID.String(), "client_user_id": a.ClientUserID.String(),
		"service_id": a.ServiceID.String(), "service_name": a.ServiceName,
		"duration_minutes": a.DurationMinutes, "price_minor": a.PriceMinor, "currency": a.Currency,
		"status": a.Status, "cancel_reason": a.CancelReason, "starts_at": a.StartsAt, "ends_at": a.EndsAt,
		"occurrence_id": occ, "booking_mode": mode,
		"location_name": a.LocationName, "location_city": a.LocationCity,
		"location_address": a.LocationAddress, "location_timezone": a.LocationTimezone,
		"work_mode": a.WorkMode, "work_mode_label": domain.WorkModeLabel(a.WorkMode),
		"work_mode_interval_id": uuidOrNil(a.WorkModeIntervalID), "chair_id": uuidOrNil(a.ChairID),
		"onsite_city_id": uuidOrNil(a.OnsiteCityID), "onsite_district_id": uuidOrNil(a.OnsiteDistrictID),
		"visit_group_id": uuidOrNil(a.VisitGroupID),
		"source":         a.Source, "booked_for_note": a.BookedForNote,
		"created_at": a.CreatedAt, "updated_at": a.UpdatedAt,
	}
}

func uuidOrNil(id *uuid.UUID) any {
	if id == nil {
		return nil
	}
	return id.String()
}

func appointmentPhotoDTO(p domain.AppointmentPhoto) map[string]any {
	return map[string]any{
		"id": p.ID.String(), "appointment_id": p.AppointmentID.String(), "media_id": p.MediaID.String(),
		"kind": p.Kind, "created_by": p.CreatedBy.String(), "created_at": p.CreatedAt,
	}
}

func (a *API) listPhotos(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	items, err := a.svc.ListAppointmentPhotos(r.Context(), id, claims.UserID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, p := range items {
		out = append(out, appointmentPhotoDTO(p))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) addPhoto(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		MediaID string `json:"media_id"`
		Kind    string `json:"kind"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	mediaID, err := uuid.Parse(req.MediaID)
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid media_id"))
		return
	}
	p, err := a.svc.AddAppointmentPhoto(r.Context(), id, claims.UserID, mediaID, req.Kind)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, appointmentPhotoDTO(*p))
}

func (a *API) deletePhoto(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	photoID, err := uuid.Parse(r.PathValue("photoID"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid photo id"))
		return
	}
	if err := a.svc.DeleteAppointmentPhoto(r.Context(), photoID, claims.UserID); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func plannerDTO(b store.PlannerBlock) map[string]any {
	var org any
	if b.OrganizationID != nil {
		org = b.OrganizationID.String()
	}
	return map[string]any{
		"id": b.ID.String(), "owner_user_id": b.OwnerUserID.String(), "title": b.Title, "category": b.Category,
		"starts_at": b.StartsAt, "ends_at": b.EndsAt, "timezone": b.Timezone, "color": b.Color,
		"organization_id": org,
	}
}

func (a *API) plannerTitles(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var orgID *uuid.UUID
	if raw := r.URL.Query().Get("organization_id"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid organization_id"))
			return
		}
		orgID = &id
	}
	var serviceMaster *uuid.UUID
	if raw := r.URL.Query().Get("service_master_id"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid service_master_id"))
			return
		}
		serviceMaster = &id
	}
	items, err := a.svc.RecentPlannerTitles(r.Context(), claims.UserID, orgID, serviceMaster)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (a *API) listPlannerBlocks(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	from, err1 := time.Parse(time.RFC3339, r.URL.Query().Get("from"))
	to, err2 := time.Parse(time.RFC3339, r.URL.Query().Get("to"))
	if err1 != nil || err2 != nil {
		now := time.Now().UTC()
		from = now.Add(-24 * time.Hour)
		to = now.Add(14 * 24 * time.Hour)
	}
	var orgID *uuid.UUID
	if v := r.URL.Query().Get("organization_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid organization_id"))
			return
		}
		orgID = &id
	}
	items, err := a.svc.ListPlannerBlocks(r.Context(), claims.UserID, from, to, orgID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	out := make([]map[string]any, 0, len(items))
	for _, b := range items {
		out = append(out, plannerDTO(b))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}

func (a *API) createPlannerBlock(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	var req struct {
		Title          string `json:"title"`
		Category       string `json:"category"`
		StartsAt       string `json:"starts_at"`
		EndsAt         string `json:"ends_at"`
		Timezone       string `json:"timezone"`
		Color          string `json:"color"`
		OrganizationID string `json:"organization_id"`
		OwnerUserID    string `json:"owner_user_id"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	starts, err1 := time.Parse(time.RFC3339, req.StartsAt)
	ends, err2 := time.Parse(time.RFC3339, req.EndsAt)
	if err1 != nil || err2 != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("starts_at and ends_at must be RFC3339"))
		return
	}
	var orgID *uuid.UUID
	if req.OrganizationID != "" {
		id, err := uuid.Parse(req.OrganizationID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid organization_id"))
			return
		}
		orgID = &id
	}
	var ownerID *uuid.UUID
	if req.OwnerUserID != "" {
		id, err := uuid.Parse(req.OwnerUserID)
		if err != nil {
			httpx.WriteError(w, r, a.log, apperr.Validation("invalid owner_user_id"))
			return
		}
		ownerID = &id
	}
	item, err := a.svc.CreatePlannerBlock(r.Context(), claims.UserID, req.Title, req.Category, req.Timezone, req.Color, starts, ends, orgID, ownerID)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, plannerDTO(*item))
}

func (a *API) movePlannerBlock(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	var req struct {
		Title    string `json:"title"`
		Category string `json:"category"`
		Color    string `json:"color"`
		StartsAt string `json:"starts_at"`
		EndsAt   string `json:"ends_at"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid json body"))
		return
	}
	starts, err1 := time.Parse(time.RFC3339, req.StartsAt)
	ends, err2 := time.Parse(time.RFC3339, req.EndsAt)
	if err1 != nil || err2 != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("starts_at and ends_at must be RFC3339"))
		return
	}
	item, err := a.svc.UpdatePlannerBlock(r.Context(), claims.UserID, id, req.Title, req.Category, req.Color, starts, ends)
	if err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	httpx.JSON(w, http.StatusOK, plannerDTO(*item))
}

func (a *API) deletePlannerBlock(w http.ResponseWriter, r *http.Request) {
	claims, _ := httpx.ClaimsFrom(r.Context())
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, a.log, apperr.Validation("invalid id"))
		return
	}
	if err := a.svc.DeletePlannerBlock(r.Context(), claims.UserID, id); err != nil {
		httpx.WriteError(w, r, a.log, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
