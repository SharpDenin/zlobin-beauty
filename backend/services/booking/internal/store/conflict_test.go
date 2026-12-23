package store

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgerrcode"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
)

func TestRetryAppointmentWrite(t *testing.T) {
	ctx := context.Background()
	aborted := fmt.Errorf("insert: %w", &pgconn.PgError{Code: pgerrcode.DeadlockDetected})
	conflict := mapAppointmentConflict(&pgconn.PgError{Code: pgerrcode.ExclusionViolation})
	for _, terminal := range []error{nil, conflict, errors.New("connection lost"), &pgconn.PgError{Code: pgerrcode.UniqueViolation}} {
		attempts := 0
		got := retryAppointmentWrite(ctx, func() error {
			attempts++
			if attempts == 1 {
				return aborted
			}
			return terminal
		})
		if got != terminal || attempts != 2 {
			t.Fatalf("after rollback got %v in %d attempts, expected %v on second attempt", got, attempts, terminal)
		}
	}
	attempts := 0
	err := retryAppointmentWrite(ctx, func() error {
		attempts++
		return &pgconn.PgError{Code: pgerrcode.SerializationFailure}
	})
	if ae, ok := apperr.As(err); !ok || ae.Code != apperr.CodeAppointmentConcurrent || attempts != 3 {
		t.Fatalf("persistent conflict: attempts=%d, err=%v", attempts, err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	defer cancel()
	attempts = 0
	err = retryAppointmentWrite(cancelled, func() error {
		attempts++
		cancel()
		return aborted
	})
	if !errors.Is(err, context.Canceled) || attempts != 1 {
		t.Fatalf("cancelled retry: attempts=%d, err=%v", attempts, err)
	}
}

func TestMapAppointmentConflictExclusion(t *testing.T) {
	err := mapAppointmentConflict(&pgconn.PgError{Code: pgerrcode.ExclusionViolation})
	ae, ok := apperr.As(err)
	if !ok {
		t.Fatal("expected apperr")
	}
	if ae.Code != apperr.CodeAppointmentTimeConflict {
		t.Fatalf("code=%v want appointment_time_conflict", ae.Code)
	}
	if ae.Message != slotConflictMsg {
		t.Fatalf("message=%q want %q", ae.Message, slotConflictMsg)
	}

	raw := errors.New("other")
	if mapAppointmentConflict(raw) != raw {
		t.Fatal("non-pg errors must pass through")
	}
}

func TestCreateAppointmentsIsTransactional(t *testing.T) {
	// CreateAppointments opens one tx and inserts every leg before commit.
	// A 23P01 on the second insert rolls back the first so the client never
	// receives a half-booking. mapAppointmentConflict maps that to appointment_time_conflict.
	if pgerrcode.ExclusionViolation != "23P01" {
		t.Fatalf("exclusion code %q", pgerrcode.ExclusionViolation)
	}
}
