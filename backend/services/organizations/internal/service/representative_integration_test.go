package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/organizations/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
)

func TestRepresentativeAccessAfterRemoval(t *testing.T) {
	svc, pool := closeIntegrationDB(t)
	ctx := t.Context()
	owner, orgID, user := uuid.New(), uuid.New(), uuid.New()
	closeExec(t, pool, `INSERT INTO organizations(id,name,type,status,published,created_by)
VALUES ($1,'Test supplier','supplier','active',TRUE,$2)`, orgID, owner)
	closeExec(t, pool, `INSERT INTO memberships(id,organization_id,user_id,role,status)
VALUES ($1,$2,$3,'owner','active')`, uuid.New(), orgID, owner)
	rep, err := svc.CreateRepresentative(ctx, owner, orgID, user, "Москва", "", "", "", nil)
	if err != nil || rep == nil || !rep.Active {
		t.Fatalf("create representative: %+v, %v", rep, err)
	}
	task, err := svc.CreateTask(ctx, owner, orgID, rep.ID, "Проверить поставку", "", "other", "", nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	route, err := svc.RecommendRoute(ctx, owner, orgID, rep.ID, time.Now(), 55, 37,
		[]domain.FieldRouteStop{{Kind: "work_task", TaskID: &task.ID}})
	if err != nil || route == nil || len(route.Stops) != 1 {
		t.Fatalf("plan route: %+v, %v", route, err)
	}
	if _, err := svc.UpdateTaskStatus(ctx, user, task.ID, "in_progress", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateStopStatus(ctx, user, orgID, route.Stops[0].ID, "en_route"); err != nil {
		t.Fatal(err)
	}
	if err := svc.DisableStaff(ctx, orgID, owner, user, "rep"); err != nil {
		t.Fatal(err)
	}
	requireCode := func(err error, code apperr.Code) {
		t.Helper()
		if app, ok := apperr.As(err); !ok || app.Code != code {
			t.Fatalf("expected %s, got %v", code, err)
		}
	}
	for _, scope := range []uuid.UUID{orgID, uuid.Nil} {
		_, err = svc.MyRepresentative(ctx, user, scope)
		requireCode(err, apperr.CodeNotFound)
	}
	_, err = svc.ListTasks(ctx, user, orgID, nil)
	requireCode(err, apperr.CodeForbidden)
	_, err = svc.ListRoutes(ctx, user, orgID, nil)
	requireCode(err, apperr.CodeForbidden)
	_, err = svc.UpdateTaskStatus(ctx, user, task.ID, "done", "")
	requireCode(err, apperr.CodeForbidden)
	_, err = svc.UpdateStopStatus(ctx, user, orgID, route.Stops[0].ID, "done")
	requireCode(err, apperr.CodeForbidden)
	_, err = svc.CreateTask(ctx, owner, orgID, rep.ID, "Назначение", "", "other", "", nil, nil, "")
	requireCode(err, apperr.CodeNotFound)
	restored, err := svc.CreateRepresentative(ctx, owner, orgID, user, "Москва", "", "", "", nil)
	if err != nil || restored == nil || !restored.Active || restored.ID != rep.ID {
		t.Fatalf("restore representative: %+v, %v", restored, err)
	}
}
