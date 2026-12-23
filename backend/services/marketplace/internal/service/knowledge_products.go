package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/zlobin/zlobin-beauty/backend/services/marketplace/internal/store"
	"github.com/zlobin/zlobin-beauty/backend/shared/apperr"
)

// Product and category UUIDs are authoritative. Older supplier imports have only
// the manufacturer's brand + SKU. Resolve these in one call per filtered request.
func (s *Service) expandProductFilters(ctx context.Context, f *store.KnowledgeListFilter) error {
	if s.commerceURL == "" || s.internalToken == "" {
		return nil
	}
	if len(f.ProductIDs)+len(f.ProductCategoryIDs) > 500 {
		return apperr.Validation("too many product filters")
	}
	data, err := json.Marshal(map[string][]uuid.UUID{"product_ids": f.ProductIDs, "category_ids": f.ProductCategoryIDs})
	if err != nil {
		return apperr.Internal(err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.commerceURL+"/v1/internal/products/knowledge", bytes.NewReader(data))
	if err != nil {
		return apperr.Internal(err)
	}
	req.Header.Set("X-Internal-Token", s.internalToken)
	req.Header.Set("Content-Type", "application/json")
	res, err := s.httpClient.Do(req)
	if err != nil {
		return apperr.Internal(err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusMethodNotAllowed {
		// Rolling deployment with a commerce instance lacking this projection.
		return nil
	}
	if res.StatusCode != http.StatusOK {
		return apperr.Internal(fmt.Errorf("commerce product filters: %d", res.StatusCode))
	}
	var result struct {
		Items []struct {
			ID         uuid.UUID  `json:"id"`
			CategoryID *uuid.UUID `json:"category_id"`
			Brand      string     `json:"brand"`
			SKU        string     `json:"sku"`
		} `json:"items"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&result); err != nil {
		return apperr.Internal(err)
	}
	for _, p := range result.Items {
		belongs := p.CategoryID != nil && containsUUID(f.ProductCategoryIDs, *p.CategoryID)
		if belongs {
			f.CategoryProductIDs = append(f.CategoryProductIDs, p.ID)
		}
		brand, sku := strings.TrimSpace(p.Brand), strings.TrimSpace(p.SKU)
		if brand == "" || sku == "" {
			continue
		}
		key := strings.ToLower(brand + "\x1f" + sku)
		if containsUUID(f.ProductIDs, p.ID) {
			f.ProductKeys = append(f.ProductKeys, key)
		}
		if belongs {
			f.CategoryProductKeys = append(f.CategoryProductKeys, key)
		}
	}
	return nil
}
