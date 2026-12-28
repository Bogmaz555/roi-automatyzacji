'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const Engine = require(path.join(__dirname, '..', 'engine', 'calculator.js'));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));

function refInput(overrides = {}) {
  return {
    ...config.defaults,
    shifts: 2,
    operatorsPerShift: 1,
    monthlyEmployerCostPln: 8000,
    workingDaysPerYear: 250,
    capexNetPln: 650000,
    taxRatePercent: 19,
    linearDepreciationRatePercent: 18,
    qualifiedCostSharePercent: 80,
    leasingDownPaymentPercent: 10,
    residualValuePercent: 1,
    annualFinancingCostPercent: 6.79,
    annualServiceAndEnergyPln: 26000,
    includeHiddenLaborCosts: true,
    additionalAnnualGainPln: 65750,
    ...overrides,
  };
}

function assertNear(actual, expected, tol = 2, msg = '') {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg} expected ${expected} got ${actual}`);
}

describe('korzyść pracy', () => {
  it('ukryte koszty przy 8000 i 250 dni', () => {
    const h = Engine.hiddenCostsPerPosition(8000, 250);
    assertNear(h, 31707, 2);
  });

  it('korzyść roczna z suwakiem 65750 (2 zmiany)', () => {
    const v = Engine.validateInputs(refInput({ additionalAnnualGainPln: 65750 }));
    const labor = Engine.computeLaborBenefit(v.value);
    assertNear(labor.annualBenefitBeforeTax, 295164, 2);
    assertNear(labor.monthlyBenefitBeforeTax, 24597, 2);
  });

  it('korzyść roczna 1 zmiana z suwakiem 32875', () => {
    const v = Engine.validateInputs(
      refInput({
        shifts: 1,
        annualServiceAndEnergyPln: 19500,
        additionalAnnualGainPln: 32875,
      })
    );
    const labor = Engine.computeLaborBenefit(v.value);
    assertNear(labor.annualBenefitBeforeTax, 141082, 2);
    assertNear(labor.monthlyBenefitBeforeTax, 11757, 2);
  });
});

describe('zgodność referencyjna 2 zmiany', () => {
  it('gotówka bez ulgi', () => {
    const v = Engine.validateInputs(refInput({ financing: 'cash', robotizationReliefEnabled: false }));
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.cf[1], 21776, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), -388686, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 30);
  });

  it('gotówka z ulgą', () => {
    const v = Engine.validateInputs(refInput({ financing: 'cash', robotizationReliefEnabled: true }));
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.cf[1], 22517, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), -379794, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 29);
  });

  it('leasing 60 mies.', () => {
    const v = Engine.validateInputs(
      refInput({ financing: 'leasing', leasingMonths: 60, robotizationReliefEnabled: true })
    );
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.leasing.monthlyAnnuity, 11435, 2);
    assertNear(s.cf[1], 11712, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), 74951, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 6);
  });

  it('leasing 48 mies.', () => {
    const v = Engine.validateInputs(
      refInput({ financing: 'leasing', leasingMonths: 48, robotizationReliefEnabled: true })
    );
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.leasing.monthlyAnnuity, 13833, 2);
    assertNear(s.cf[1], 9313, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), 45991, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 8);
  });
});

describe('zgodność referencyjna 1 zmiana', () => {
  const oneShift = (o) =>
    refInput({
      shifts: 1,
      annualServiceAndEnergyPln: 19500,
      additionalAnnualGainPln: 32875,
      ...o,
    });

  it('gotówka bez ulgi', () => {
    const v = Engine.validateInputs(oneShift({ financing: 'cash', robotizationReliefEnabled: false }));
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.cf[1], 11376, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), -513494, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 58);
  });

  it('gotówka z ulgą', () => {
    const v = Engine.validateInputs(oneShift({ financing: 'cash', robotizationReliefEnabled: true }));
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.cf[1], 12117, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), -504602, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 54);
  });

  it('leasing 60 — brak zwrotu w 5 latach', () => {
    const v = Engine.validateInputs(
      oneShift({ financing: 'leasing', leasingMonths: 60, robotizationReliefEnabled: true })
    );
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.cf[1], 1311, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), -49856, 2);
    const pb = Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax);
    assert.equal(pb.month, null);
    assert.match(pb.label, /Brak zwrotu/);
  });

  it('leasing 48 — zwrot w miesiącu 60', () => {
    const v = Engine.validateInputs(
      oneShift({ financing: 'leasing', leasingMonths: 48, robotizationReliefEnabled: true })
    );
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.cf[1], -1088, 2);
    assertNear(Engine.cumulativeAtMonth(s, 12), -78816, 2);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 60);
  });
});

describe('pozostałe przypadki', () => {
  it('gotówka CIT 0% — zwrot dokładnie w miesiącu 60 i saldo 5 lat = 0', () => {
    const v = Engine.validateInputs(
      refInput({
        capexNetPln: 650_000,
        financing: 'cash',
        taxRateMode: 'custom',
        customTaxRatePercent: 0,
        robotizationReliefEnabled: false,
        includeHiddenLaborCosts: false,
        additionalAnnualGainPln: 130_000,
        annualServiceAndEnergyPln: 0,
        shifts: 1,
        operatorsPerShift: 1,
        monthlyEmployerCostPln: 0,
      })
    );
    assert.equal(v.ok, true);
    const s = Engine.buildMonthlySeries(v.value);
    const cum60 = Engine.cumulativeAtMonth(s, 60);
    assert.ok(
      Engine.balanceIsNonNegative(cum60) && Engine.balanceIsNonNegative(-cum60),
      `saldo po 60 mies. powinno być 0 (w granicy błędu FP), jest ${cum60}`
    );
    assert.equal(cum60, s.months[59].cumulativeCashFlow);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 60);
  });

  it('rzeczywisty niedobór gotówkowy — brak zwrotu w horyzoncie', () => {
    const v = Engine.validateInputs(
      refInput({
        capexNetPln: 650_000,
        financing: 'cash',
        taxRateMode: 'custom',
        customTaxRatePercent: 0,
        robotizationReliefEnabled: false,
        includeHiddenLaborCosts: false,
        additionalAnnualGainPln: 129_999,
        annualServiceAndEnergyPln: 0,
        shifts: 1,
        operatorsPerShift: 1,
        monthlyEmployerCostPln: 0,
      })
    );
    const s = Engine.buildMonthlySeries(v.value);
    const cum60 = Engine.cumulativeAtMonth(s, 60);
    assert.ok(cum60 < -0.01, `oczekiwany niedobór, saldo ${cum60}`);
    const pb = Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax);
    assert.equal(pb.month, null);
    assert.match(pb.label, /Brak zwrotu/);
  });

  it('walidacja odrzuca zły leasing', () => {
    const bad = Engine.validateInputs(refInput({ leasingMonths: 0 }));
    assert.equal(bad.ok, false);
    const frac = Engine.validateInputs(refInput({ leasingMonths: 0.4 }));
    assert.equal(frac.ok, false);
    const overHorizon = Engine.validateInputs(refInput({ leasingMonths: 61 }));
    assert.equal(overHorizon.ok, false);
    assert.ok(overHorizon.errors.some((e) => e.includes('60')));
    const sumPct = Engine.validateInputs(
      refInput({ leasingDownPaymentPercent: 60, residualValuePercent: 50 })
    );
    assert.equal(sumPct.ok, false);
    assert.ok(sumPct.errors.some((e) => e.includes('100%')));
  });

  it('wysoki wykup — przejściowe przejście przez zero bez trwałego zwrotu', () => {
    const v = Engine.validateInputs(
      refInput({
        capexNetPln: 100_000,
        financing: 'leasing',
        leasingDownPaymentPercent: 10,
        residualValuePercent: 80,
        leasingMonths: 60,
        annualFinancingCostPercent: 0,
        taxRateMode: 'custom',
        customTaxRatePercent: 0,
        robotizationReliefEnabled: false,
        includeHiddenLaborCosts: false,
        additionalAnnualGainPln: 12_000,
        annualServiceAndEnergyPln: 0,
        shifts: 1,
        operatorsPerShift: 1,
        monthlyEmployerCostPln: 0,
      })
    );
    assert.equal(v.ok, true);
    const s = Engine.buildMonthlySeries(v.value);
    assertNear(s.monthlyBenefitBeforeTax, 1000, 0);
    let cum = s.cf[0];
    let firstCrossing = null;
    for (let m = 1; m <= Engine.HORIZON_MONTHS; m++) {
      const prev = cum;
      cum += s.cf[m];
      if (prev < 0 && cum >= 0 && firstCrossing == null) firstCrossing = m;
    }
    assert.ok(firstCrossing != null && firstCrossing >= 12 && firstCrossing <= 14, 'przejściowe przejście przez zero ok. mies. 12–14');
    assert.ok(Engine.cumulativeAtMonth(s, 60) < 0);
    const pb = Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax);
    assert.equal(pb.month, null);
    assert.match(pb.label, /Brak zwrotu w horyzoncie 5 lat/);
  });

  it('leasing — spłata kapitału i wykup = kwota finansowana; przy r=0 odsetki = 0', () => {
    const v = Engine.validateInputs(
      refInput({ financing: 'leasing', leasingMonths: 60, annualFinancingCostPercent: 6.79 })
    );
    const ls = Engine.leasingSchedule(v.value);
    let principalSum = 0;
    let interestSum = 0;
    for (let m = 0; m < v.value.leasingMonths; m++) {
      principalSum += ls.months[m].principal;
      interestSum += ls.months[m].interest;
    }
    assertNear(principalSum + ls.buyout, ls.financedAmount, 1);
    assert.ok(interestSum > 0);

    const v0 = Engine.validateInputs(
      refInput({ financing: 'leasing', leasingMonths: 60, annualFinancingCostPercent: 0 })
    );
    const ls0 = Engine.leasingSchedule(v0.value);
    let interest0 = 0;
    let principal0 = 0;
    for (let m = 0; m < v0.value.leasingMonths; m++) {
      interest0 += ls0.months[m].interest;
      principal0 += ls0.months[m].principal;
    }
    assert.equal(interest0, 0);
    assertNear(principal0 + ls0.buyout, ls0.financedAmount, 1);
  });

  it('leasing 0% wpłaty — zwrot nie w miesiącu 0 przy CAPEX > 0', () => {
    // Korzyść celowo niska, aby rata przewyższała nadwyżkę i przepływ zszedł poniżej zera.
    const v = Engine.validateInputs(
      refInput({
        financing: 'leasing',
        leasingDownPaymentPercent: 0,
        leasingMonths: 60,
        robotizationReliefEnabled: true,
        includeHiddenLaborCosts: false,
        additionalAnnualGainPln: 0,
        monthlyEmployerCostPln: 3000,
      })
    );
    const s = Engine.buildMonthlySeries(v.value);
    assert.equal(s.initialOutlay, 0);
    assert.ok(v.value.capexNetPln > 0);
    assert.ok(s.cf[1] < 0, 'pierwszy miesiąc powinien być ujemny');
    const pb = Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax);
    assert.notEqual(pb.month, 0);
    let cum = s.cf[0];
    const cumulative = [cum];
    for (let m = 1; m <= Engine.HORIZON_MONTHS; m++) {
      cum += s.cf[m];
      cumulative[m] = cum;
    }
    let expectedMonth = null;
    for (let m = 0; m <= Engine.HORIZON_MONTHS; m++) {
      let staysNonNeg = true;
      for (let k = m; k <= Engine.HORIZON_MONTHS; k++) {
        if (cumulative[k] < 0) {
          staysNonNeg = false;
          break;
        }
      }
      if (staysNonNeg) {
        expectedMonth = m;
        break;
      }
    }
    assert.ok(cumulative.some((c) => c < 0), 'przepływ powinien zejść poniżej zera');
    assert.equal(pb.month, expectedMonth);
    assert.notEqual(pb.month, 0);
  });

  it('leasing r=0', () => {
    const v = Engine.validateInputs(
      refInput({ annualFinancingCostPercent: 0, financing: 'leasing', leasingMonths: 60 })
    );
    const ls = Engine.leasingSchedule(v.value);
    assert.ok(Number.isFinite(ls.monthlyAnnuity));
  });

  it('leasing — stabilna rata przy bardzo małym oprocentowaniu', () => {
    const financed = 585000;
    const buyout = 6500;
    const n = 60;
    const rates = [0, 1e-14, 1e-10, 0.000001, 6.79];
    for (const annualPercent of rates) {
      const v = Engine.validateInputs(
        refInput({ financing: 'leasing', leasingMonths: n, annualFinancingCostPercent: annualPercent })
      );
      const r = annualPercent / 100 / 12;
      const expected = Engine.roundMoney(Engine.leasingAnnuityPayment(financed, buyout, n, r));
      const ls = Engine.leasingSchedule(v.value);
      assert.ok(Number.isFinite(ls.monthlyAnnuity), 'miesięczna rata musi być skończona przy ' + annualPercent + '%');
      assertNear(ls.monthlyAnnuity, expected, 2, 'annual ' + annualPercent + '%');
      const result = Engine.fullCalculation(v.value, config);
      assert.ok(Number.isFinite(result.base.cumulative5Years));
    }
  });

  it('CAPEX 0 i dodatnia korzyść — zwrot 0', () => {
    const v = Engine.validateInputs(refInput({ capexNetPln: 0, financing: 'cash' }));
    const s = Engine.buildMonthlySeries(v.value);
    assert.equal(Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax).month, 0);
  });

  it('CSV BOM i escapowanie', () => {
    const v = Engine.validateInputs(refInput());
    const result = Engine.fullCalculation(v.value, config);
    const csv = Engine.buildCsv(result);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes(';'));
    const inj = Engine.csvEscapeCell('=1+1', true);
    assert.ok(inj.startsWith("'"));
    const injWs = Engine.csvEscapeCell('  =1+1', true);
    assert.ok(injWs.startsWith("'"));
    const injLf = Engine.csvEscapeCell('\n=cmd', true);
    assert.equal(injLf, "\"'\n=cmd\"");
    assert.equal(Engine.csvEscapeCell('-65000', false), '-65000');
    assert.equal(Engine.csvEscapeCell('-12,5', false), '-12,5');
    assert.ok(!/;'-?\d/.test(csv), 'ujemne kwoty bez neutralizacji apostrofem');
    const y0 = result.annualTable.find((r) => r.year === 0);
    assert.ok(y0 && y0.cashFlow < 0, 'rok 0 ma ujemny przepływ');
    const y0CashPln = String(Math.round(y0.cashFlow * 100) / 100).replace('.', ',');
    assert.ok(csv.includes(`0;${y0CashPln};`), 'rok 0: ujemny przepływ jako liczba w CSV');
    const quoted = Engine.csvEscapeCell('tekst;z średnikiem', true);
    assert.ok(quoted.startsWith('"') && quoted.endsWith('"'));
    const multiline = Engine.csvEscapeCell('linia\ndruga', true);
    assert.ok(multiline.startsWith('"') && multiline.endsWith('"') && multiline.includes('\n'));
  });

  it('ROI — mnożnik bez zaokrąglenia do groszy przed procentami', () => {
    const v = Engine.validateInputs(refInput({ financing: 'cash', robotizationReliefEnabled: false }));
    const summary = Engine.computeScenarioSummary(v.value, config, 'base');
    const ratio = Engine.cumulativeAtMonth(summary.series, Engine.HORIZON_MONTHS) / summary.initialOutlay;
    assert.equal(summary.roi5Years, ratio);
  });

  it('CSV zachowuje przecinek dziesiętny w liczbach PL', () => {
    const cell = Engine.csvEscapeCell('24597,5', false);
    assert.equal(cell, '24597,5');
    const v = Engine.validateInputs(refInput());
    const result = Engine.fullCalculation(v.value, config);
    const csv = Engine.buildCsv(result);
    const decimalComma = csv.match(/;\d+,\d+;/);
    assert.ok(decimalComma, 'CSV powinien zawierać przecinki dziesiętne');
    assert.ok(!/\d+\.\d+/.test(csv.split(';').slice(0, 30).join(';')), 'początek eksportu bez kropek dziesiętnych');
  });

  it('ujemna oszczędność — brak zwrotu', () => {
    const v = Engine.validateInputs(
      refInput({ additionalAnnualGainPln: 0, annualServiceAndEnergyPln: 500000 })
    );
    const s = Engine.buildMonthlySeries(v.value);
    const pb = Engine.paybackMonth(s, v.value.capexNetPln, s.monthlyBenefitBeforeTax);
    assert.equal(pb.month, null);
  });

  it('własna stawka podatku — pusta przy trybie custom jest odrzucana', () => {
    const bad = Engine.validateInputs({
      ...refInput(),
      taxRateMode: 'custom',
      customTaxRatePercent: '',
    });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('własną stawkę')));
    const okCit = Engine.validateInputs({
      ...refInput(),
      taxRateMode: 'cit19',
      customTaxRatePercent: '',
    });
    assert.equal(okCit.ok, true);
    assert.equal(okCit.value.taxRatePercent, 19);
  });

  it('scenariusze — mnożnik tylko na dodatnie składniki korzyści', () => {
    const v = Engine.validateInputs(refInput());
    const full = Engine.fullCalculation(v.value, config);
    const labor = Engine.computeLaborBenefit(v.value);
    const positivePart =
      labor.breakdown.basicSavings + labor.breakdown.hiddenTotal + labor.breakdown.additionalAnnualGainPln;
    const service = labor.breakdown.annualServiceAndEnergyPln;
    assertNear(full.scenarios.base.annualBenefitBeforeTax, labor.annualBenefitBeforeTax, 0);
    assertNear(full.scenarios.cautious.annualBenefitBeforeTax, positivePart * 0.7 - service, 2);
    assertNear(full.scenarios.optimistic.annualBenefitBeforeTax, positivePart * 1.15 - service, 2);
    assert.ok(full.scenarios.cautious.annualBenefitBeforeTax < full.scenarios.optimistic.annualBenefitBeforeTax);
  });

  it('wynik księgowy vs przepływ — rok 1 różnią się przy leasingu', () => {
    const v = Engine.validateInputs(refInput({ financing: 'leasing' }));
    const s = Engine.buildMonthlySeries(v.value);
    const table = Engine.annualTable(s);
    const y1 = table.find((r) => r.year === 1);
    assert.notEqual(y1.cashFlow, y1.accountingResult);
  });
});

// --- Skala, szum zmiennoprzecinkowy i spójność serii skumulowanej ---

function cashZeroTaxInput(capex, annualGain, overrides = {}) {
  return refInput({
    capexNetPln: capex,
    financing: 'cash',
    taxRateMode: 'custom',
    customTaxRatePercent: 0,
    robotizationReliefEnabled: false,
    includeHiddenLaborCosts: false,
    additionalAnnualGainPln: annualGain,
    annualServiceAndEnergyPln: 0,
    shifts: 1,
    operatorsPerShift: 1,
    monthlyEmployerCostPln: 0,
    ...overrides,
  });
}

describe('tolerancja zależna od skali', () => {
  for (const capex of [650_000, 1_700_000, 10_000_000, 123_456_789]) {
    it(`gotówka CIT 0%, CAPEX ${capex}: zwrot dokładnie w miesiącu 60, saldo 0`, () => {
      const v = Engine.validateInputs(cashZeroTaxInput(capex, capex / 5));
      assert.equal(v.ok, true, JSON.stringify(v.errors));
      const s = Engine.buildMonthlySeries(v.value);
      assert.equal(Engine.cumulativeAtMonth(s, 60), 0);
      assert.equal(Engine.paybackMonth(s, capex, s.monthlyBenefitBeforeTax).month, 60);
    });

    it(`CAPEX ${capex}: niedobór 1 zł i 0,01 zł nie jest maskowany`, () => {
      for (const shortfall of [1, 0.01]) {
        const v = Engine.validateInputs(cashZeroTaxInput(capex, capex / 5 - shortfall / 5));
        const s = Engine.buildMonthlySeries(v.value);
        const cum60 = Engine.cumulativeAtMonth(s, 60);
        assertNear(cum60, -shortfall, 0.0005, `niedobór ${shortfall}`);
        const pb = Engine.paybackMonth(s, capex, s.monthlyBenefitBeforeTax);
        assert.equal(pb.month, null, `niedobór ${shortfall} zł: brak zwrotu`);
      }
    });
  }

  it('przypadek z recenzji: CAPEX 1 700 000 i 340 000 zł/rok → zwrot w 60 mies.', () => {
    const v = Engine.validateInputs(cashZeroTaxInput(1_700_000, 340_000));
    const s = Engine.buildMonthlySeries(v.value);
    assert.equal(s.cumulative[60], 0);
    assert.equal(Engine.paybackMonth(s, 1_700_000, s.monthlyBenefitBeforeTax).month, 60);
  });

  it('tolerancja jest mniejsza niż 1 grosz nawet dla bardzo dużych skal', () => {
    assert.ok(Engine.floatTolerance([1e9, -1e9, 1e9, 1e9, 1e9]) < 0.01);
    assert.ok(Engine.floatTolerance(new Array(61).fill(1e12)) < 0.01);
  });

  it('sumowanie Neumaiera jest dokładniejsze niż naiwne', () => {
    assert.equal(Engine.neumaierSum([1e16, 1, -1e16, 1, 1]), 3);
  });

  it('jedna seria skumulowana: KPI, wykres, tabela miesięczna i tabela roczna są spójne', () => {
    const v = Engine.validateInputs(refInput({ financing: 'cash', robotizationReliefEnabled: true }));
    const r = Engine.fullCalculation(v.value, config);
    const s = r.base.series;
    const pts = r.chartPoints.find((c) => c.key === 'base').points;
    for (let m = 0; m <= 60; m++) {
      assert.equal(pts[m].cumulative, s.cumulative[m]);
      assert.equal(Engine.cumulativeAtMonth(s, m), s.cumulative[m]);
      if (m >= 1) assert.equal(s.months[m - 1].cumulativeCashFlow, s.cumulative[m]);
    }
    assert.equal(r.base.cumulative5Years, s.cumulative[60]);
    let running = r.annualTable[0].cashFlow;
    for (let y = 1; y <= 5; y++) running += r.annualTable[y].cashFlow;
    assertNear(running, s.cumulative[60], 0.06);
  });
});

describe('limity wejść pieniężnych', () => {
  it('odrzuca nierealne kwoty', () => {
    assert.equal(Engine.validateInputs(refInput({ capexNetPln: 2e9 })).ok, false);
    assert.equal(Engine.validateInputs(refInput({ capexNetPln: 1e9 })).ok, true);
    assert.equal(Engine.validateInputs(refInput({ annualServiceAndEnergyPln: 2e9 })).ok, false);
    assert.equal(Engine.validateInputs(refInput({ additionalAnnualGainPln: 2e9 })).ok, false);
    assert.equal(Engine.validateInputs(refInput({ monthlyEmployerCostPln: 5e6 })).ok, false);
    assert.equal(Engine.validateInputs(refInput({ operatorsPerShift: 100000 })).ok, false);
    assert.equal(Engine.validateInputs(refInput({ annualFinancingCostPercent: 1e6 })).ok, false);
  });

  it('wynik przy maksymalnych wartościach jest skończony', () => {
    const v = Engine.validateInputs(
      refInput({ capexNetPln: 1e9, additionalAnnualGainPln: 1e9, monthlyEmployerCostPln: 1e6, operatorsPerShift: 1000 })
    );
    assert.equal(v.ok, true);
    const r = Engine.fullCalculation(v.value, config);
    assert.ok(Number.isFinite(r.base.cumulative5Years));
  });
});

describe('ulga na robotyzację — okres naliczania', () => {
  const relief = (o) => refInput({ financing: 'cash', robotizationReliefEnabled: true, ...o });

  it('domyślnie wyłączona, start styczeń 2027', () => {
    assert.equal(config.defaults.robotizationReliefEnabled, false);
    assert.equal(config.defaults.investmentStartYear, 2027);
    assert.equal(config.defaults.investmentStartMonth, 1);
    const r = Engine.fullCalculation(Engine.validateInputs(refInput()).value, config);
    assert.equal(r.base.reliefMonths, 0);
    assert.ok(r.base.series.months.every((m) => m.relief === 0));
  });

  it('start styczeń 2027 → dodatnia ulga we wszystkich 60 miesiącach (amortyzacja 18%)', () => {
    const v = Engine.validateInputs(relief({ investmentStartYear: 2027, investmentStartMonth: 1 }));
    assert.equal(Engine.buildMonthlySeries(v.value).reliefMonths, 60);
  });

  it('amortyzacja 100% rocznie → dodatnia ulga tylko 12 miesięcy', () => {
    const v = Engine.validateInputs(
      relief({ investmentStartYear: 2027, investmentStartMonth: 1, linearDepreciationRatePercent: 100 })
    );
    assert.equal(Engine.buildMonthlySeries(v.value).reliefMonths, 12);
  });

  it('udział KUP 0% → brak miesięcy z dodatnią ulgą', () => {
    const v = Engine.validateInputs(
      relief({ investmentStartYear: 2027, investmentStartMonth: 1, qualifiedCostSharePercent: 0 })
    );
    assert.equal(Engine.buildMonthlySeries(v.value).reliefMonths, 0);
  });

  it('start lipiec 2033 → ulga tylko do grudnia 2036 (42 mies.)', () => {
    const v = Engine.validateInputs(relief({ investmentStartYear: 2033, investmentStartMonth: 7 }));
    const s = Engine.buildMonthlySeries(v.value);
    assert.equal(s.reliefMonths, 42);
    assert.ok(s.months[41].relief > 0, 'mies. 42 = grudzień 2036');
    assert.equal(s.months[42].relief, 0, 'mies. 43 = styczeń 2037');
    assert.equal(s.months[59].relief, 0);
  });

  it('start grudzień 2036 → 1 miesiąc; styczeń 2037 → 0', () => {
    const a = Engine.validateInputs(relief({ investmentStartYear: 2036, investmentStartMonth: 12 }));
    assert.equal(Engine.buildMonthlySeries(a.value).reliefMonths, 1);
    const b = Engine.validateInputs(relief({ investmentStartYear: 2037, investmentStartMonth: 1 }));
    assert.equal(Engine.buildMonthlySeries(b.value).reliefMonths, 0);
  });

  it('walidacja daty startu (tylko gdy ulga włączona)', () => {
    assert.equal(Engine.validateInputs(relief({ investmentStartMonth: 13 })).ok, false);
    assert.equal(Engine.validateInputs(relief({ investmentStartYear: 1999 })).ok, false);
    assert.equal(Engine.validateInputs(relief({ investmentStartYear: '' })).ok, false);
    assert.equal(
      Engine.validateInputs(refInput({ robotizationReliefEnabled: false, investmentStartMonth: 13 })).ok,
      true
    );
  });

  it('liczba miesięcy ulgi trafia do CSV', () => {
    const v = Engine.validateInputs(relief({ investmentStartYear: 2033, investmentStartMonth: 7 }));
    const csv = Engine.buildCsv(Engine.fullCalculation(v.value, config));
    assert.ok(csv.includes('Miesiące z dodatnią ulgą (z 60);42'));
    assert.ok(csv.includes('Start inwestycji (rok-miesiąc);2033-07'));
    const off = Engine.buildCsv(Engine.fullCalculation(Engine.validateInputs(refInput()).value, config));
    assert.ok(off.includes('Miesiące z dodatnią ulgą (z 60);0'));
  });
});

describe('wynik księgowy w pełnej precyzji', () => {
  it('roczny wynik księgowy = suma niezaokrąglonych składników, zaokrąglona raz', () => {
    const v = Engine.validateInputs(refInput({ financing: 'leasing', robotizationReliefEnabled: true }));
    const s = Engine.buildMonthlySeries(v.value);
    const table = Engine.annualTable(s);
    for (let y = 1; y <= 5; y++) {
      const parts = [];
      for (let m = (y - 1) * 12 + 1; m <= y * 12; m++) {
        const r = s.raw[m - 1];
        parts.push(s.months[m - 1].benefitBeforeTax - r.depreciation - r.interest - r.tax + r.relief);
      }
      assert.equal(table[y].accountingResult, Engine.roundMoney(Engine.neumaierSum(parts)));
    }
  });

  it('suwak dodatkowego zysku w UI ma krok umożliwiający 32875', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
    const m = html.match(/name="additionalAnnualGainPln"[^>]*step="(\d+)"/);
    assert.ok(m && 32875 % Number(m[1]) === 0, 'krok suwaka musi dzielić 32875');
  });
});