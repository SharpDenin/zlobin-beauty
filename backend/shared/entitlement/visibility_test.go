package entitlement

import "testing"

func TestVisitTechnicalViewOwnerAlwaysSees(t *testing.T) {
	for _, skip := range []bool{false, true} {
		for _, omit := range []bool{false, true} {
			v := VisitTechnicalView(true, false, skip, omit, false)
			if !v.RevealScheme || !v.RevealFormula {
				t.Fatalf("owner skip=%v omit=%v: %+v", skip, omit, v)
			}
		}
	}
}

func TestVisitTechnicalViewFourCombinationsPaidPeer(t *testing.T) {
	cases := []struct {
		skip, omit, scheme, formula bool
	}{
		{false, false, true, true},
		{true, false, false, true},
		{false, true, true, false},
		{true, true, false, false},
	}
	for _, c := range cases {
		v := VisitTechnicalView(false, false, c.skip, c.omit, true)
		if v.RevealScheme != c.scheme || v.RevealFormula != c.formula {
			t.Fatalf("skip=%v omit=%v got %+v want scheme=%v formula=%v", c.skip, c.omit, v, c.scheme, c.formula)
		}
	}
}

func TestVisitTechnicalViewFreePeerHidesBoth(t *testing.T) {
	for _, skip := range []bool{false, true} {
		for _, omit := range []bool{false, true} {
			v := VisitTechnicalView(false, false, skip, omit, false)
			if v.RevealScheme || v.RevealFormula {
				t.Fatalf("free peer skip=%v omit=%v: %+v", skip, omit, v)
			}
		}
	}
}

func TestVisitTechnicalViewClientRespectsBothPrivacyFlags(t *testing.T) {
	for _, owner := range []bool{false, true} {
		for _, paid := range []bool{false, true} {
			for _, skip := range []bool{false, true} {
				for _, omit := range []bool{false, true} {
					v := VisitTechnicalView(owner, true, skip, omit, paid)
					if v.RevealScheme != !skip || v.RevealFormula != !omit {
						t.Fatalf("client owner=%v premium=%v skip=%v omit=%v: %+v", owner, paid, skip, omit, v)
					}
				}
			}
		}
	}
}

func TestCanOmitFormulaRequiresPremium(t *testing.T) {
	if CanOmitFormula(Snapshot{EffectivePlan: PlanFree}) {
		t.Fatal("free cannot omit formula")
	}
	if !CanOmitFormula(Snapshot{EffectivePlan: PlanPremium}) {
		t.Fatal("premium can omit formula")
	}
}

func TestSkipFeatureIndependentFromOmit(t *testing.T) {
	snap := Snapshot{EffectivePlan: PlanPremium, Features: []string{FeatureSkipServiceScheme}}
	if !CanSkipServiceScheme(snap) {
		t.Fatal("skip_service_scheme must still work")
	}
	if !CanOmitFormula(snap) {
		t.Fatal("omit_formula is premium, not the skip feature")
	}
	free := Snapshot{EffectivePlan: PlanFree, Features: []string{}}
	if CanSkipServiceScheme(free) || CanOmitFormula(free) {
		t.Fatal("free has neither skip nor omit")
	}
}
