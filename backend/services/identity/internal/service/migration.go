package service

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/identity/internal/domain"
	"github.com/zlobin/zlobin-beauty/backend/services/identity/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/auth"
	"github.com/zlobin/zlobin-beauty/backend/shared/ids"
)

const migrationClaimTTL = 14 * 24 * time.Hour

type CreateMigrationInput struct {
	SourceURL string
	Comment   string
	ClientIP  string
}

type MigrationDTO struct {
	Migration domain.AccountMigration
	User      *domain.User
	ClaimURL  string // plaintext only on create handoff response
}

func (s *Service) CreateAccountMigration(ctx context.Context, in CreateMigrationInput) (*MigrationDTO, error) {
	source := strings.TrimSpace(in.SourceURL)
	comment := strings.TrimSpace(in.Comment)
	if source == "" {
		return nil, apperr.Validation("source_url is required")
	}
	if len(source) > 2000 {
		return nil, apperr.Validation("source_url is too long")
	}
	if len(comment) > 4000 {
		return nil, apperr.Validation("comment is too long")
	}

	now := s.now().UTC()
	migID := ids.New()
	userID := ids.New()
	email := fmt.Sprintf("migrate+%s@salon-x.internal", migID.String())
	rawPass, err := randomSecret(24)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	hash, err := auth.HashPassword(rawPass)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	displayName := "Перенос аккаунта"
	user := domain.User{
		ID:           userID,
		Email:        &email,
		PasswordHash: hash,
		DisplayName:  displayName,
		Status:       "active",
		Roles:        []string{domain.RoleClient, domain.RoleMaster},
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if err := s.store.CreateUser(ctx, user); err != nil {
		return nil, apperr.Internal(err)
	}
	if err := s.startPremiumTrial(ctx, user.ID, now); err != nil {
		return nil, apperr.Internal(err)
	}
	pending, _ := json.Marshal(map[string]any{"migration_id": migID.String(), "status": domain.MigrationStatusPaid})
	_ = s.store.UpsertPreference(ctx, user.ID, domain.MigrationPendingPrefKey, pending, now)

	m := domain.AccountMigration{
		ID:          migID,
		Status:      domain.MigrationStatusPaid,
		SourceURL:   source,
		Comment:     comment,
		AmountRub:   domain.MigrationAmountRub,
		DraftUserID: userID,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := s.store.CreateAccountMigration(ctx, m); err != nil {
		return nil, apperr.Internal(err)
	}
	_ = s.security(ctx, &userID, "account_migration.created", map[string]any{
		"migration_id": migID.String(), "amount_rub": domain.MigrationAmountRub, "mock_paid": true,
	})
	return &MigrationDTO{Migration: m, User: &user}, nil
}

func (s *Service) AdminListMigrations(ctx context.Context, status string, limit, offset int) ([]domain.AccountMigration, int, error) {
	f := store.AccountMigrationListFilter{Status: strings.TrimSpace(status), Limit: limit, Offset: offset}
	items, err := s.store.ListAccountMigrations(ctx, f)
	if err != nil {
		return nil, 0, apperr.Internal(err)
	}
	total, err := s.store.CountAccountMigrations(ctx, f)
	if err != nil {
		return nil, 0, apperr.Internal(err)
	}
	return items, total, nil
}

func (s *Service) AdminGetMigration(ctx context.Context, id uuid.UUID) (*MigrationDTO, error) {
	m, err := s.store.GetAccountMigration(ctx, id)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if m == nil {
		return nil, apperr.NotFound("migration not found")
	}
	user, err := s.store.GetUserByID(ctx, m.DraftUserID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	dto := &MigrationDTO{Migration: *m, User: user}
	if m.ClaimURL != nil {
		dto.ClaimURL = *m.ClaimURL
	}
	return dto, nil
}

func (s *Service) AdminStartMigration(ctx context.Context, actor, id uuid.UUID) (*MigrationDTO, error) {
	m, err := s.store.GetAccountMigration(ctx, id)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if m == nil {
		return nil, apperr.NotFound("migration not found")
	}
	if m.Status != domain.MigrationStatusPaid && m.Status != domain.MigrationStatusInProgress {
		return nil, apperr.Conflict("migration cannot be started in status " + m.Status)
	}
	now := s.now().UTC()
	m.Status = domain.MigrationStatusInProgress
	m.StartedBy = &actor
	m.UpdatedAt = now
	if err := s.store.UpdateAccountMigration(ctx, *m); err != nil {
		return nil, apperr.Internal(err)
	}
	meta, _ := json.Marshal(map[string]any{"status": m.Status})
	_ = s.store.AddAudit(ctx, ids.New(), actor, "account_migration.started", "account_migration", &id, meta, now)
	return s.AdminGetMigration(ctx, id)
}

func (s *Service) AdminHandoffMigration(ctx context.Context, actor, id uuid.UUID) (*MigrationDTO, string, error) {
	m, err := s.store.GetAccountMigration(ctx, id)
	if err != nil {
		return nil, "", apperr.Internal(err)
	}
	if m == nil {
		return nil, "", apperr.NotFound("migration not found")
	}
	if m.Status != domain.MigrationStatusInProgress && m.Status != domain.MigrationStatusPaid {
		return nil, "", apperr.Conflict("migration cannot be handed off in status " + m.Status)
	}
	raw, err := randomSecret(32)
	if err != nil {
		return nil, "", apperr.Internal(err)
	}
	hash := auth.HashToken(raw)
	now := s.now().UTC()
	exp := now.Add(migrationClaimTTL)
	base := s.publicAppURL
	if base == "" {
		base = "http://localhost:5173"
	}
	claimURL := base + "/migrate/claim/" + raw

	m.Status = domain.MigrationStatusReadyForClaim
	m.ClaimTokenHash = &hash
	m.ClaimTokenExpiresAt = &exp
	m.ClaimURL = nil // never persist raw claim token
	m.HandedOffBy = &actor
	m.UpdatedAt = now
	if err := s.store.UpdateAccountMigration(ctx, *m); err != nil {
		return nil, "", apperr.Internal(err)
	}
	pending, _ := json.Marshal(map[string]any{
		"migration_id": m.ID.String(), "status": domain.MigrationStatusReadyForClaim,
	})
	_ = s.store.UpsertPreference(ctx, m.DraftUserID, domain.MigrationPendingPrefKey, pending, now)

	s.notifyUser(ctx, m.DraftUserID, "account_migration.ready",
		"Аккаунт готов",
		"Перенос завершён. Откройте ссылку и укажите email и пароль для входа.",
		"account_migration", &m.ID)

	meta, _ := json.Marshal(map[string]any{"status": m.Status})
	_ = s.store.AddAudit(ctx, ids.New(), actor, "account_migration.handed_off", "account_migration", &id, meta, now)

	dto, err := s.AdminGetMigration(ctx, id)
	if err != nil {
		return nil, "", err
	}
	dto.ClaimURL = claimURL
	return dto, claimURL, nil
}

func (s *Service) PreviewMigrationClaim(ctx context.Context, rawToken string) (*MigrationDTO, error) {
	m, err := s.migrationByClaimToken(ctx, rawToken)
	if err != nil {
		return nil, err
	}
	user, err := s.store.GetUserByID(ctx, m.DraftUserID)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return &MigrationDTO{Migration: *m, User: user}, nil
}

type ClaimMigrationInput struct {
	Token       string
	Email       string
	Password    string
	DisplayName string
	ClientIP    string
	UserAgent   string
}

func (s *Service) ClaimAccountMigration(ctx context.Context, in ClaimMigrationInput) (*AuthResult, error) {
	m, err := s.migrationByClaimToken(ctx, in.Token)
	if err != nil {
		return nil, err
	}
	email := strings.TrimSpace(strings.ToLower(in.Email))
	if email == "" || !strings.Contains(email, "@") {
		return nil, apperr.Validation("invalid email")
	}
	if strings.HasSuffix(email, "@salon-x.internal") {
		return nil, apperr.Validation("choose a real email")
	}
	if len(in.Password) < 8 {
		return nil, apperr.Validation("password must be at least 8 characters")
	}
	existing, err := s.store.GetUserByEmail(ctx, email)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if existing != nil && existing.ID != m.DraftUserID {
		return nil, apperr.EmailTaken()
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	now := s.now().UTC()
	if err := s.store.UpdateUserEmailAndPassword(ctx, m.DraftUserID, email, hash, now); err != nil {
		return nil, apperr.Internal(err)
	}
	if name := strings.TrimSpace(in.DisplayName); name != "" {
		_ = s.store.UpdateUserDisplayName(ctx, m.DraftUserID, name, now)
	}
	m.Status = domain.MigrationStatusClaimed
	m.ClaimedAt = &now
	m.ClaimTokenHash = nil
	m.ClaimTokenExpiresAt = nil
	m.UpdatedAt = now
	if err := s.store.UpdateAccountMigration(ctx, *m); err != nil {
		return nil, apperr.Internal(err)
	}
	cleared, _ := json.Marshal(map[string]any{"status": "claimed"})
	_ = s.store.UpsertPreference(ctx, m.DraftUserID, domain.MigrationPendingPrefKey, cleared, now)

	user, err := s.store.GetUserByID(ctx, m.DraftUserID)
	if err != nil || user == nil {
		return nil, apperr.Internal(err)
	}
	_ = s.security(ctx, &user.ID, "account_migration.claimed", map[string]any{"migration_id": m.ID.String()})
	var ip, ua *string
	if in.ClientIP != "" {
		ip = &in.ClientIP
	}
	if in.UserAgent != "" {
		ua = &in.UserAgent
	}
	return s.issue(ctx, *user, ip, ua)
}

func (s *Service) AdminImpersonate(ctx context.Context, actor, target uuid.UUID) (*AuthResult, error) {
	if actor == target {
		return nil, apperr.Validation("cannot impersonate yourself")
	}
	user, err := s.store.GetUserByID(ctx, target)
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if user == nil {
		return nil, apperr.NotFound("user not found")
	}
	if user.Status != "active" {
		return nil, apperr.Forbidden("target account is not active")
	}
	for _, r := range user.Roles {
		if r == domain.RoleSystemAdmin {
			return nil, apperr.Forbidden("cannot impersonate another platform admin")
		}
	}
	now := s.now().UTC()
	meta, _ := json.Marshal(map[string]any{"target_user_id": target.String()})
	_ = s.store.AddAudit(ctx, ids.New(), actor, "user.impersonated", "user", &target, meta, now)
	_ = s.security(ctx, &actor, "admin.impersonate", map[string]any{"target": target.String()})
	return s.issue(ctx, *user, nil, nil)
}

func (s *Service) migrationByClaimToken(ctx context.Context, rawToken string) (*domain.AccountMigration, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, apperr.Validation("token is required")
	}
	m, err := s.store.GetAccountMigrationByClaimHash(ctx, auth.HashToken(rawToken))
	if err != nil {
		return nil, apperr.Internal(err)
	}
	if m == nil || m.Status != domain.MigrationStatusReadyForClaim {
		return nil, apperr.Validation("invalid or expired token")
	}
	now := s.now().UTC()
	if m.ClaimTokenExpiresAt == nil || !now.Before(*m.ClaimTokenExpiresAt) {
		return nil, apperr.Validation("invalid or expired token")
	}
	return m, nil
}

func (s *Service) notifyUser(ctx context.Context, userID uuid.UUID, typ, title, body, entityType string, entityID *uuid.UUID) {
	if s.communicationsURL == "" || s.internalToken == "" {
		return
	}
	payload := map[string]any{
		"user_id": userID.String(), "type": typ, "title": title, "body": body, "entity_type": entityType,
	}
	if entityID != nil {
		payload["entity_id"] = entityID.String()
	}
	raw, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.communicationsURL+"/v1/internal/notifications", bytes.NewReader(raw))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Internal-Token", s.internalToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
}

func randomSecret(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
