package service

import "testing"

func TestCoworkingProfileDetailsKeepExistingReadinessRules(t *testing.T) {
	for _, tt := range []struct {
		name       string
		chairs     int
		cabinets   int
		facilities map[string]bool
		other      string
		wantReady  bool
	}{
		{name: "chairs only", chairs: 1, facilities: map[string]bool{"restroom": true}, wantReady: true},
		{name: "cabinets only with custom facility", cabinets: 1, other: "  Вход через ресепшен  ", wantReady: true},
		{name: "must have inventory count", other: "Ресепшен"},
		{name: "unchecked facilities do not count", chairs: 1, facilities: map[string]bool{"restroom": false}, other: "  "},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := validateCoworkingDetails(tt.chairs, tt.cabinets, tt.facilities, tt.other)
			if (err == nil) != tt.wantReady {
				t.Fatalf("want readiness %t, got error %v", tt.wantReady, err)
			}
		})
	}
}
