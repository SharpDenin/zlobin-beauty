package httpx

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
	"github.com/zlobin/zlobin-beauty/backend/shared/auth"
)

type ctxKey string

const (
	KeyRequestID ctxKey = "request_id"
	KeyClaims    ctxKey = "claims"
)

type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

type ErrorDetail struct {
	Code      string         `json:"code"`
	Message   string         `json:"message"`
	RequestID string         `json:"request_id"`
	Details   map[string]any `json:"details,omitempty"`
}

func RequestID(r *http.Request) string {
	if v, ok := r.Context().Value(KeyRequestID).(string); ok && v != "" {
		return v
	}
	return ""
}

func ClaimsFrom(ctx context.Context) (*auth.Claims, bool) {
	c, ok := ctx.Value(KeyClaims).(*auth.Claims)
	return c, ok
}

func WithRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-ID")
		if id == "" {
			id = uuid.NewString()
		}
		w.Header().Set("X-Request-ID", id)
		ctx := context.WithValue(r.Context(), KeyRequestID, id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func DecodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

// DecodeJSONMessage turns json.Decoder errors into short user-facing validation text.
// Unknown fields and type mismatches are surfaced; raw Go dump is avoided.
func DecodeJSONMessage(err error) string {
	if err == nil {
		return "invalid json body"
	}
	msg := err.Error()
	if strings.HasPrefix(msg, "json: unknown field ") {
		field := strings.Trim(strings.TrimPrefix(msg, "json: unknown field "), `"`)
		if field != "" {
			return "unknown field: " + field
		}
	}
	if strings.Contains(msg, "cannot unmarshal") {
		return "invalid field type in json body"
	}
	if errors.Is(err, io.ErrUnexpectedEOF) || msg == "EOF" {
		return "empty or truncated json body"
	}
	return "invalid json body"
}

func WriteError(w http.ResponseWriter, r *http.Request, log *slog.Logger, err error) {
	// Browsers abort in-flight reads when the user changes screens. Record
	// the disconnect in access logs only when the request itself was cancelled.
	if errors.Is(r.Context().Err(), context.Canceled) && errors.Is(err, context.Canceled) {
		const clientClosedRequest = 499
		w.WriteHeader(clientClosedRequest)
		return
	}
	rid := RequestID(r)
	var ae *apperr.AppError
	if errors.As(err, &ae) {
		if log != nil {
			if ae.HTTPStatus >= 500 {
				log.Error("request failed", "error", ae.Err, "code", ae.Code, "request_id", rid)
			} else {
				log.Info("request error", "code", ae.Code, "status", ae.HTTPStatus, "message", ae.Message, "request_id", rid)
			}
		}
		if ae.Code == apperr.CodeRateLimited && ae.Details != nil {
			if v, ok := ae.Details["retry_after"]; ok {
				switch n := v.(type) {
				case int:
					if n > 0 {
						w.Header().Set("Retry-After", strconv.Itoa(n))
					}
				case int64:
					if n > 0 {
						w.Header().Set("Retry-After", strconv.FormatInt(n, 10))
					}
				case float64:
					if n > 0 {
						w.Header().Set("Retry-After", strconv.Itoa(int(n)))
					}
				}
			}
		}
		JSON(w, ae.HTTPStatus, ErrorBody{Error: ErrorDetail{
			Code:      string(ae.Code),
			Message:   ae.Message,
			RequestID: rid,
			Details:   ae.Details,
		}})
		return
	}
	if log != nil {
		log.Error("unhandled error", "error", err, "request_id", rid)
	}
	JSON(w, http.StatusInternalServerError, ErrorBody{Error: ErrorDetail{Code: string(apperr.CodeInternal), Message: "internal error", RequestID: rid}})
}

func RequireSystemAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := ClaimsFrom(r.Context())
		if !ok || !auth.HasRole(claims, "system_admin") {
			WriteError(w, r, nil, apperr.Forbidden("system_admin role required"))
			return
		}
		next.ServeHTTP(w, r)
	})
}

func ParsePage(limitRaw, offsetRaw string) (limit, offset int) {
	limit = 20
	if n, err := strconv.Atoi(strings.TrimSpace(limitRaw)); err == nil && n > 0 {
		limit = n
	}
	if limit > 100 {
		limit = 100
	}
	if n, err := strconv.Atoi(strings.TrimSpace(offsetRaw)); err == nil && n > 0 {
		offset = n
	}
	return limit, offset
}

func ParseOptionalUUID(raw string) (*uuid.UUID, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		return nil, err
	}
	return &id, nil
}

func ParseOptionalBool(raw string) (*bool, error) {
	raw = strings.TrimSpace(strings.ToLower(raw))
	if raw == "" {
		return nil, nil
	}
	switch raw {
	case "true", "1", "yes":
		v := true
		return &v, nil
	case "false", "0", "no":
		v := false
		return &v, nil
	default:
		return nil, errors.New("invalid boolean")
	}
}

// AccessGate validates that a parsed access token is still usable (active
// session + active user). Nil keeps parse-only behaviour for unit tests.
type AccessGate interface {
	Check(ctx context.Context, claims *auth.Claims) error
}

func BearerAuth(secret string) func(http.Handler) http.Handler {
	return BearerAuthGated(secret, nil)
}

// BearerAuthGated parses the access JWT then optionally runs AccessGate (session/user status).
func BearerAuthGated(secret string, gate AccessGate) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := r.Header.Get("Authorization")
			if !strings.HasPrefix(h, "Bearer ") {
				// No credentials at all: a plain 401, not an "expired session".
				WriteError(w, r, nil, apperr.Unauthorized("authentication required"))
				return
			}
			claims, err := auth.ParseAccessToken(secret, strings.TrimPrefix(h, "Bearer "))
			if err != nil {
				// Malformed/expired/forged token: the client should try a refresh.
				w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
				WriteError(w, r, nil, apperr.SessionExpired())
				return
			}
			if gate != nil {
				if err := gate.Check(r.Context(), claims); err != nil {
					if ae, ok := apperr.As(err); ok && ae.Code == apperr.CodeAccountBlocked {
						WriteError(w, r, nil, ae)
						return
					}
					w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
					if ae, ok := apperr.As(err); ok {
						WriteError(w, r, nil, ae)
						return
					}
					WriteError(w, r, nil, apperr.SessionInvalid())
					return
				}
			}
			ctx := context.WithValue(r.Context(), KeyClaims, claims)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

// InternalAuth guards service-to-service endpoints with a shared secret
// token, checked against the X-Internal-Token header. If token is empty
// (not configured), all requests are rejected.
func InternalAuth(token string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if token == "" || r.Header.Get("X-Internal-Token") != token {
				WriteError(w, r, nil, apperr.Unauthorized("invalid internal token"))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func OptionalBearerAuth(secret string) func(http.Handler) http.Handler {
	return OptionalBearerAuthGated(secret, nil)
}

// OptionalBearerAuthGated injects claims only when the token parses and the gate allows it.
// Revoked/blocked tokens are treated as anonymous (no 401) so public pages keep working.
func OptionalBearerAuthGated(secret string, gate AccessGate) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := r.Header.Get("Authorization")
			if strings.HasPrefix(h, "Bearer ") {
				claims, err := auth.ParseAccessToken(secret, strings.TrimPrefix(h, "Bearer "))
				if err == nil {
					if gate == nil || gate.Check(r.Context(), claims) == nil {
						r = r.WithContext(context.WithValue(r.Context(), KeyClaims, claims))
					}
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

// RequireBearerAccess rejects requests that present a Bearer token that fails AccessGate.
// Requests without Authorization pass through (public routes). Used at the gateway edge.
func RequireBearerAccess(secret string, gate AccessGate) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := r.Header.Get("Authorization")
			if !strings.HasPrefix(h, "Bearer ") || gate == nil {
				next.ServeHTTP(w, r)
				return
			}
			claims, err := auth.ParseAccessToken(secret, strings.TrimPrefix(h, "Bearer "))
			if err != nil {
				w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
				WriteError(w, r, nil, apperr.SessionExpired())
				return
			}
			if err := gate.Check(r.Context(), claims); err != nil {
				if ae, ok := apperr.As(err); ok && ae.Code == apperr.CodeAccountBlocked {
					WriteError(w, r, nil, ae)
					return
				}
				w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
				if ae, ok := apperr.As(err); ok {
					WriteError(w, r, nil, ae)
					return
				}
				WriteError(w, r, nil, apperr.SessionInvalid())
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func CORS(origins []string) func(http.Handler) http.Handler {
	allowed := map[string]struct{}{}
	for _, o := range origins {
		allowed[o] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if _, ok := allowed[origin]; ok {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Request-ID, Idempotency-Key, Range, If-None-Match")
				w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Expose-Headers", "X-Request-ID, Content-Range, Accept-Ranges, Content-Length, ETag")
				w.Header().Set("Access-Control-Max-Age", "600")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		next.ServeHTTP(w, r)
	})
}

func MaxBytes(n int64) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Body = http.MaxBytesReader(w, r.Body, n)
			next.ServeHTTP(w, r)
		})
	}
}

func AccessLog(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			ww := &statusWriter{ResponseWriter: w, status: 200}
			next.ServeHTTP(ww, r)
			log.Info("http",
				"method", r.Method,
				"path", r.URL.Path,
				"status", ww.status,
				"duration_ms", time.Since(start).Milliseconds(),
				"request_id", RequestID(r),
			)
		})
	}
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

// Unwrap lets http.ResponseController reach the real connection (deadlines, flush).
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// Flush keeps streaming responses (media, SSE) working through the access-log wrapper.
func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// DeadlineRule returns the read/write budget for a request. ok=false keeps the default.
type DeadlineRule func(r *http.Request) (read, write time.Duration, ok bool)

// Deadlines sets per-request read/write deadlines. The http.Server must be configured with
// ReadTimeout/WriteTimeout = 0 and rely on these rules instead: a fixed server-wide timeout
// (e.g. 15s) silently kills slow mobile uploads and long media streams.
func Deadlines(defaultRead, defaultWrite time.Duration, rules ...DeadlineRule) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			read, write := defaultRead, defaultWrite
			for _, rule := range rules {
				if rd, wr, ok := rule(r); ok {
					read, write = rd, wr
					break
				}
			}
			rc := http.NewResponseController(w)
			now := time.Now()
			if read > 0 {
				_ = rc.SetReadDeadline(now.Add(read))
			}
			if write > 0 {
				_ = rc.SetWriteDeadline(now.Add(write))
			}
			next.ServeHTTP(w, r)
		})
	}
}

// IsBodyTooLarge reports whether err comes from http.MaxBytesReader.
func IsBodyTooLarge(err error) bool {
	var mbe *http.MaxBytesError
	return errors.As(err, &mbe)
}

func Healthz(w http.ResponseWriter, _ *http.Request) {
	JSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func Readyz(check func(context.Context) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := check(ctx); err != nil {
			JSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
			return
		}
		JSON(w, http.StatusOK, map[string]string{"status": "ready"})
	}
}
