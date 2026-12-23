package routing

import (
	"testing"
	"time"
)

func TestPlanPreservesStopsWithoutCoordinates(t *testing.T) {
	stops := []Stop{
		{ID: "task", Duration: 12 * time.Minute},
		{ID: "salon", Latitude: 55.8, Longitude: 37.6, Duration: 8 * time.Minute},
	}
	for _, origin := range [][2]float64{{55.7, 37.5}, {0, 0}} {
		plan, err := (Haversine{}).Plan(t.Context(), origin[0], origin[1], stops)
		if err != nil || len(plan.Order) != 2 || plan.Order[0] == plan.Order[1] || len(plan.Legs) != 2 || plan.TotalMin < 20 {
			t.Fatalf("missing stop or visit duration for origin %v: %+v, %v", origin, plan, err)
		}
		if origin[0] != 0 && plan.Order[0] != 1 {
			t.Fatal("stop with known distance must come first")
		}
	}
}
