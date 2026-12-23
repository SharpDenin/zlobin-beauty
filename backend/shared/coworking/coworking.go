// Package coworking defines the branch data exchanged by Organizations and Booking.
package coworking

import "github.com/google/uuid"

type Consumables struct {
	Materials bool     `json:"materials"`
	Towels    bool     `json:"towels"`
	Collars   bool     `json:"collars"`
	Gloves    bool     `json:"gloves"`
	Capes     bool     `json:"capes"`
	Dye       bool     `json:"dye"`
	Custom    []string `json:"custom"`
}

// Branch contains only the branch details displayed alongside a published offer.
type Branch struct {
	ID              uuid.UUID       `json:"id"`
	Name            string          `json:"name"`
	City            string          `json:"city"`
	AddressLine     string          `json:"address_line"`
	Timezone        string          `json:"timezone"`
	PhotoMediaID    *uuid.UUID      `json:"photo_media_id,omitempty"`
	Facilities      map[string]bool `json:"facilities"`
	FacilitiesOther string          `json:"facilities_other"`
	Consumables     Consumables     `json:"consumables"`
}

// BranchStatus is internal. Profile completeness, consent and branch activity are
// separate from publishing an individual workplace (which Booking owns).
type BranchStatus struct {
	Branch          Branch    `json:"branch"`
	OrganizationID  uuid.UUID `json:"organization_id"`
	Active          bool      `json:"active"`
	OffersCoworking bool      `json:"offers_coworking"`
	Ready           bool      `json:"ready"`
	SameSalon       bool      `json:"same_salon"`
	ChairCount      int       `json:"chair_count"`
	CabinetCount    int       `json:"cabinet_count"`
}

type BranchLookup struct {
	BranchIDs []uuid.UUID `json:"branch_ids"`
	ActorID   uuid.UUID   `json:"actor_id"`
}
