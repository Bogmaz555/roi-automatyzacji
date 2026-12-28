/**
 * Silnik B — kalkulator ROI automatyzacji (bez DOM).
 * UMD: przeglądarka (RoiEngine) i Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RoiEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const HORIZON_MONTHS = 60;

  /** Ostatni miesiąc kalendarzowy, za który naliczana jest ulga (grudzień 2036). */
  const RELIEF_LAST_YEAR = 2036;
  const RELIEF_LAST_MONTH = 12;
  const RELIEF_MIN_START_YEAR = 2025;
  const RELIEF_MAX_START_YEAR = 2045;

  /** Górne limity wejść pieniężnych (ochrona przed przepełnieniem i utratą precyzji). */
  const MAX_CAPEX_PLN = 1e9;
  const MAX_ANNUAL_PLN = 1e9;
  const MAX_MONTHLY_COST_PLN = 1e6;
  const MAX_OPERATORS_PER_SHIFT = 1000;
  const MAX_FINANCING_COST_PERCENT = 100;

  /** Mnożnik tolerancji względem Number.EPSILON × suma |przepływów| (błąd FP, nie niedobór). */
  const FP_TOLERANCE_FACTOR = 64;
  /** Twardy limit tolerancji — wyraźnie mniejszy niż 1 grosz (0,01 zł). */
  const MAX_FP_TOLERANCE = 0.001;

  function roundMoney(n) {
    if (!Number.isFinite(n)) return NaN;
    return Math.round(n * 100) / 100 + 0; // + 0 usuwa „−0”
  }

  /** Sumowanie kompensowane (Neumaier). */
  function neumaierSum(values) {
    let sum = 0;
    let c = 0;
    for (const v of values) {
      const t = sum + v;
      if (Math.abs(sum) >= Math.abs(v)) c += sum - t + v;
      else c += v - t + sum;
      sum = t;
    }
    return sum + c;
  }

  /** Tolerancja błędu zmiennoprzecinkowego zależna od skali wszystkich przepływów. */
  function floatTolerance(values) {
    let scale = 0;
    for (const v of values) scale += Math.abs(v);
    return Math.min(scale * Number.EPSILON * FP_TOLERANCE_FACTOR, MAX_FP_TOLERANCE);
  }

  /** Wartość będąca wyłącznie błędem FP (|x| ≤ tol) → dokładnie 0. */
  function snapToZero(x, tol) {
    return Math.abs(x) <= tol ? 0 : x + 0;
  }

  function balanceIsNonNegative(x) {
    return x >= 0;
  }

  function parseNum(v) {
    if (v === '' || v === null || v === undefined) return NaN;
    if (typeof v === 'number') return v;
    const trimmed = String(v).trim();
    if (trimmed === '') return NaN;
    const n = Number(trimmed.replace(/\s/g, '').replace(',', '.'));
    return n;
  }

  /**
   * Jedna wspólna seria skumulowana (sumowanie kompensowane + normalizacja szumu FP do zera).
   * Używana przez KPI, wykres, tabele, CSV i okres zwrotu.
   */
  function buildCumulativeFromCf(cf) {
    const tol = floatTolerance(cf);
    const cumulative = [];
    let sum = 0;
    let c = 0;
    for (let m = 0; m < cf.length; m++) {
      const v = cf[m];
      const t = sum + v;
      if (Math.abs(sum) >= Math.abs(v)) c += sum - t + v;
      else c += v - t + sum;
      sum = t;
      cumulative[m] = snapToZero(sum + c, tol);
    }
    return cumulative;
  }

  /** Miesiąc kalendarzowy (rok·12 + miesiąc−1) dla miesiąca modelu m (1 = miesiąc startu inwestycji). */
  function calendarIndex(input, m) {
    return input.investmentStartYear * 12 + (input.investmentStartMonth - 1) + (m - 1);
  }

  function reliefEligibleInMonth(input, m) {
    return calendarIndex(input, m) <= RELIEF_LAST_YEAR * 12 + (RELIEF_LAST_MONTH - 1);
  }

  /**
   * @typedef {Object} CalcInput
   */

  function validateInputs(raw) {
    const errors = [];
    const shifts = parseNum(raw.shifts);
    const operatorsPerShift = parseNum(raw.operatorsPerShift);
    const monthlyEmployerCostPln = parseNum(raw.monthlyEmployerCostPln);
    const workingDaysPerYear = parseNum(raw.workingDaysPerYear);
    const capexNetPln = parseNum(raw.capexNetPln);
    const leasingDownPaymentPercent = parseNum(raw.leasingDownPaymentPercent);
    const leasingMonths = parseNum(raw.leasingMonths);
    const annualFinancingCostPercent = parseNum(raw.annualFinancingCostPercent);
    const residualValuePercent = parseNum(raw.residualValuePercent);
    const annualServiceAndEnergyPln = parseNum(raw.annualServiceAndEnergyPln);
    const additionalAnnualGainPln = parseNum(raw.additionalAnnualGainPln);
    const taxRatePercent = parseNum(raw.taxRatePercent);
    const qualifiedCostSharePercent = parseNum(raw.qualifiedCostSharePercent);
    const linearDepreciationRatePercent = parseNum(raw.linearDepreciationRatePercent);
    const investmentStartYear = parseNum(raw.investmentStartYear);
    const investmentStartMonth = parseNum(raw.investmentStartMonth);

    const financingRaw = raw.financing;
    /** @type {'cash' | 'leasing' | null} */
    let financing = null;
    if (financingRaw === 'cash') financing = 'cash';
    else if (financingRaw === 'leasing') financing = 'leasing';
    else errors.push('Wybierz formę finansowania: gotówka lub leasing.');
    const includeHiddenLaborCosts = Boolean(raw.includeHiddenLaborCosts);
    const robotizationReliefEnabled = Boolean(raw.robotizationReliefEnabled);

    if (![1, 2, 3].includes(shifts)) errors.push('Wybierz liczbę zmian: 1, 2 lub 3.');
    if (
      !Number.isFinite(operatorsPerShift) ||
      operatorsPerShift <= 0 ||
      operatorsPerShift > MAX_OPERATORS_PER_SHIFT ||
      !Number.isInteger(operatorsPerShift)
    ) {
      errors.push('Liczba operatorów na zmianę musi być liczbą całkowitą od 1 do ' + MAX_OPERATORS_PER_SHIFT + '.');
    }
    if (!Number.isFinite(monthlyEmployerCostPln) || monthlyEmployerCostPln < 0 || monthlyEmployerCostPln > MAX_MONTHLY_COST_PLN) {
      errors.push('Koszt etatu musi być liczbą od 0 do 1 000 000 zł miesięcznie.');
    }
    if (
      !Number.isFinite(workingDaysPerYear) ||
      workingDaysPerYear < 1 ||
      workingDaysPerYear > 366 ||
      !Number.isInteger(workingDaysPerYear)
    ) {
      errors.push('Liczba dni roboczych w roku musi być liczbą całkowitą od 1 do 366.');
    }
    if (!Number.isFinite(capexNetPln) || capexNetPln < 0 || capexNetPln > MAX_CAPEX_PLN) {
      errors.push('CAPEX musi być liczbą od 0 do 1 000 000 000 zł.');
    }
    if (financing === 'leasing') {
      if (!Number.isFinite(leasingDownPaymentPercent) || leasingDownPaymentPercent < 0 || leasingDownPaymentPercent > 100) {
        errors.push('Wpłata własna leasingu musi być od 0% do 100%.');
      }
      if (!Number.isFinite(residualValuePercent) || residualValuePercent < 0 || residualValuePercent > 100) {
        errors.push('Wartość wykupu musi być od 0% do 100%.');
      }
      if (
        Number.isFinite(leasingDownPaymentPercent) &&
        Number.isFinite(residualValuePercent) &&
        leasingDownPaymentPercent + residualValuePercent > 100
      ) {
        errors.push('Suma wpłaty własnej i wartości wykupu nie może przekraczać 100% wartości CAPEX.');
      }
      if (
        !Number.isFinite(leasingMonths) ||
        leasingMonths < 1 ||
        leasingMonths > HORIZON_MONTHS ||
        !Number.isInteger(leasingMonths)
      ) {
        errors.push('Okres leasingu musi być liczbą całkowitą od 1 do 60 miesięcy (horyzont analizy).');
      }
      if (
        !Number.isFinite(annualFinancingCostPercent) ||
        annualFinancingCostPercent < 0 ||
        annualFinancingCostPercent > MAX_FINANCING_COST_PERCENT
      ) {
        errors.push('Roczny koszt finansowania musi być od 0% do 100%.');
      }
    }
    if (!Number.isFinite(annualServiceAndEnergyPln) || annualServiceAndEnergyPln < 0 || annualServiceAndEnergyPln > MAX_ANNUAL_PLN) {
      errors.push('Roczny koszt serwisu i energii musi być liczbą od 0 do 1 000 000 000 zł.');
    }
    if (!Number.isFinite(additionalAnnualGainPln)) {
      errors.push('Dodatkowy zysk roczny musi być liczbą.');
    } else if (additionalAnnualGainPln < 0) {
      errors.push('Dodatkowy zysk roczny nie może być ujemny (obniż korzyść suwakiem tylko w dół do zera).');
    } else if (additionalAnnualGainPln > MAX_ANNUAL_PLN) {
      errors.push('Dodatkowy zysk roczny nie może przekraczać 1 000 000 000 zł.');
    }
    if (
      robotizationReliefEnabled &&
      (!Number.isInteger(investmentStartYear) ||
        investmentStartYear < RELIEF_MIN_START_YEAR ||
        investmentStartYear > RELIEF_MAX_START_YEAR ||
        !Number.isInteger(investmentStartMonth) ||
        investmentStartMonth < 1 ||
        investmentStartMonth > 12)
    ) {
      errors.push(
        'Rok rozpoczęcia inwestycji musi być z zakresu ' +
          RELIEF_MIN_START_YEAR + '–' + RELIEF_MAX_START_YEAR + ', a miesiąc od 1 do 12.'
      );
    }

    const taxRateMode =
      raw.taxRateMode === 'cit9' ? 'cit9' : raw.taxRateMode === 'custom' ? 'custom' : raw.taxRateMode === 'cit19' ? 'cit19' : null;
    let resolvedTaxRatePercent = taxRatePercent;
    if (taxRateMode === 'cit9') {
      resolvedTaxRatePercent = 9;
    } else if (taxRateMode === 'cit19') {
      resolvedTaxRatePercent = 19;
    } else if (taxRateMode === 'custom') {
      const rawCustom = raw.customTaxRatePercent;
      if (rawCustom === '' || rawCustom === null || rawCustom === undefined) {
        errors.push('Podaj własną stawkę podatku (%) lub wybierz inną opcję stawki.');
        resolvedTaxRatePercent = NaN;
      } else {
        resolvedTaxRatePercent = parseNum(rawCustom);
      }
    }
    if (!Number.isFinite(resolvedTaxRatePercent) || resolvedTaxRatePercent < 0 || resolvedTaxRatePercent > 100) {
      if (!errors.some((e) => e.includes('własną stawkę'))) {
        errors.push('Stawka podatku musi być od 0% do 100%.');
      }
    }
    if (!Number.isFinite(qualifiedCostSharePercent) || qualifiedCostSharePercent < 0 || qualifiedCostSharePercent > 100) {
      errors.push('Udział kosztu kwalifikowanego musi być od 0% do 100%.');
    }
    if (!Number.isFinite(linearDepreciationRatePercent) || linearDepreciationRatePercent <= 0 || linearDepreciationRatePercent > 100) {
      errors.push('Stawka amortyzacji musi być z przedziału (0, 100].');
    }

    if (errors.length || financing == null) {
      return { ok: false, errors };
    }

    return {
      ok: true,
      value: {
        shifts,
        operatorsPerShift,
        monthlyEmployerCostPln,
        workingDaysPerYear,
        capexNetPln,
        financing,
        leasingDownPaymentPercent,
        leasingMonths: Math.round(leasingMonths),
        annualFinancingCostPercent,
        residualValuePercent,
        annualServiceAndEnergyPln,
        includeHiddenLaborCosts,
        additionalAnnualGainPln,
        robotizationReliefEnabled,
        investmentStartYear: Number.isFinite(investmentStartYear) ? investmentStartYear : 2027,
        investmentStartMonth: Number.isFinite(investmentStartMonth) ? investmentStartMonth : 1,
        taxRatePercent: resolvedTaxRatePercent,
        qualifiedCostSharePercent,
        linearDepreciationRatePercent,
      },
    };
  }

  function hiddenCostsPerPosition(monthlyEmployerCostPln, workingDaysPerYear) {
    const ann = monthlyEmployerCostPln * 12;
    const substitutions = (ann / workingDaysPerYear) * 1.5 * 36;
    const rotation = 0.2 * 12000 * (monthlyEmployerCostPln / 8000);
    const overtime = 120 * 1.5 * (monthlyEmployerCostPln / 168);
    return substitutions + rotation + overtime;
  }

  function computeLaborBenefit(input, benefitMultiplier = 1) {
    const ann = input.monthlyEmployerCostPln * 12;
    const positions = input.shifts * input.operatorsPerShift;
    const basicSavings = positions * ann;
    let hiddenTotal = 0;
    if (input.includeHiddenLaborCosts) {
      hiddenTotal = positions * hiddenCostsPerPosition(input.monthlyEmployerCostPln, input.workingDaysPerYear);
    }
    const scaledBenefits =
      (basicSavings + hiddenTotal + input.additionalAnnualGainPln) * benefitMultiplier;
    const grossAnnual = scaledBenefits - input.annualServiceAndEnergyPln;
    const monthlyBenefitBeforeTax = grossAnnual / 12;
    return {
      ann,
      positions,
      basicSavings,
      hiddenTotal,
      annualBenefitBeforeTax: grossAnnual,
      monthlyBenefitBeforeTax: monthlyBenefitBeforeTax,
      breakdown: {
        basicSavings,
        hiddenTotal,
        additionalAnnualGainPln: input.additionalAnnualGainPln,
        annualServiceAndEnergyPln: input.annualServiceAndEnergyPln,
        benefitMultiplier,
      },
    };
  }

  function depreciationInMonth(k, capex, annualDepRatePercent) {
    if (capex <= 0) return 0;
    const depM = (capex * annualDepRatePercent) / 100 / 12;
    const prior = depM * (k - 1);
    return Math.max(0, Math.min(depM, capex - prior));
  }

  function reliefInMonth(k, input, depK) {
    if (!input.robotizationReliefEnabled || input.capexNetPln <= 0) return 0;
    if (!reliefEligibleInMonth(input, k)) return 0;
    const cit = input.taxRatePercent / 100;
    const share = input.qualifiedCostSharePercent / 100;
    return 0.5 * share * depK * cit;
  }

  /** Liczba miesięcy (0–60) z faktycznie dodatnią ulgą. */
  function countReliefMonths(input) {
    if (!input.robotizationReliefEnabled || input.capexNetPln <= 0) return 0;
    let n = 0;
    for (let m = 1; m <= HORIZON_MONTHS; m++) {
      const depK = depreciationInMonth(m, input.capexNetPln, input.linearDepreciationRatePercent);
      if (reliefInMonth(m, input, depK) > 0) n++;
    }
    return n;
  }

  /**
   * Rata annuitetowa leasingu (pełna precyzja). Dla r > 0: log1p/expm1; dla r = 0: liniowa spłata.
   */
  function leasingAnnuityPayment(financed, buyout, n, r) {
    if (financed <= 0 && buyout <= 0) return 0;
    if (r === 0) return (financed - buyout) / n;
    const log1pR = Math.log1p(r);
    const discount = Math.exp(-n * log1pR);
    const pvBuyout = buyout * discount;
    const annuityFactor = -Math.expm1(-n * log1pR);
    return ((financed - pvBuyout) * r) / annuityFactor;
  }

  function leasingSchedule(input) {
    const capex = input.capexNetPln;
    const down = (input.leasingDownPaymentPercent / 100) * capex;
    const buyout = (input.residualValuePercent / 100) * capex;
    const financed = capex - down;
    const n = input.leasingMonths;
    const r = input.annualFinancingCostPercent / 100 / 12;

    const payment = leasingAnnuityPayment(financed, buyout, n, r);

    const months = [];
    let balance = financed;
    for (let m = 1; m <= HORIZON_MONTHS; m++) {
      let instPayment = 0;
      let interest = 0;
      let principal = 0;
      if (m <= n && financed > 0) {
        interest = balance * r;
        principal = payment - interest;
        if (principal > balance) principal = balance;
        balance -= principal;
        instPayment = payment;
        if (m === n) instPayment += buyout;
      }
      months.push({ payment: instPayment, interest, principal });
    }

    return {
      downPayment: down,
      buyout,
      financedAmount: financed,
      monthlyAnnuity: roundMoney(payment),
      months,
    };
  }

  function monthlyTaxComponent(S, depK, interestK, reliefK, taxRatePercent) {
    const cit = taxRatePercent / 100;
    const taxable = S - depK - interestK;
    return cit * taxable - reliefK;
  }

  function buildMonthlySeries(input, benefitMultiplier = 1) {
    const labor = computeLaborBenefit(input, benefitMultiplier);
    const S = labor.monthlyBenefitBeforeTax;
    const cit = input.taxRatePercent / 100;

    const leasing = input.financing === 'leasing' ? leasingSchedule(input) : null;
    const initialOutlay =
      input.financing === 'cash' ? input.capexNetPln : leasing ? leasing.downPayment : 0;

    const months = [];
    /** Składniki wyniku księgowego w pełnej precyzji (bez zaokrągleń). */
    const raw = [];

    const cf = [-initialOutlay];

    for (let m = 1; m <= HORIZON_MONTHS; m++) {
      const depK = depreciationInMonth(m, input.capexNetPln, input.linearDepreciationRatePercent);
      const reliefK = reliefInMonth(m, input, depK);

      let paymentK = 0;
      let interestK = 0;
      if (leasing) {
        const lm = leasing.months[m - 1];
        paymentK = lm.payment;
        interestK = lm.interest;
      }

      let taxK;
      let netCf;
      if (input.financing === 'cash') {
        taxK = cit * (S - depK);
        netCf = S - taxK + reliefK;
      } else {
        taxK = cit * (S - depK - interestK);
        netCf = S - paymentK - taxK + reliefK;
      }

      raw.push({ depreciation: depK, interest: interestK, tax: taxK, relief: reliefK });
      months.push({
        month: m,
        benefitBeforeTax: S,
        depreciation: roundMoney(depK),
        interest: roundMoney(interestK),
        payment: roundMoney(paymentK),
        tax: roundMoney(taxK),
        relief: roundMoney(reliefK),
        netCashFlow: roundMoney(netCf),
        cumulativeCashFlow: 0, // uzupełniane poniżej wspólną serią skumulowaną
        accountingProfit: roundMoney(S - depK - interestK - (taxK - reliefK)),
      });
      cf.push(netCf);
    }

    const cumulative = buildCumulativeFromCf(cf);
    for (let m = 1; m <= HORIZON_MONTHS; m++) months[m - 1].cumulativeCashFlow = cumulative[m];

    return {
      labor,
      leasing,
      initialOutlay,
      months,
      raw,
      cf,
      cumulative,
      reliefMonths: countReliefMonths(input),
      monthlyBenefitBeforeTax: S,
      annualBenefitBeforeTax: labor.annualBenefitBeforeTax,
    };
  }

  function paybackMonth(series, capex, monthlyBenefit) {
    const capexNet = Number.isFinite(capex) ? capex : 0;
    if (monthlyBenefit <= 0 && capexNet > 0 && series.initialOutlay > 0) {
      return { month: null, label: 'Brak zwrotu — oszczędność miesięczna jest ujemna lub zerowa.' };
    }
    if (capexNet === 0 && monthlyBenefit > 0) {
      return { month: 0, label: '0' };
    }

    const cumulative = series.cumulative;

    for (let m = 0; m <= HORIZON_MONTHS; m++) {
      let staysNonNeg = true;
      for (let k = m; k <= HORIZON_MONTHS; k++) {
        if (!balanceIsNonNegative(cumulative[k])) {
          staysNonNeg = false;
          break;
        }
      }
      if (staysNonNeg) {
        return { month: m, label: String(m) };
      }
    }

    return { month: null, label: 'Brak zwrotu w horyzoncie 5 lat' };
  }

  function firstYearNetCash(series) {
    // Sumowanie kompensowane i ta sama tolerancja skali co we wspólnej serii skumulowanej.
    return snapToZero(neumaierSum(series.cf.slice(1, 13)), floatTolerance(series.cf));
  }

  function cumulativeAtMonth(series, m) {
    return series.cumulative[m];
  }

  function annualTable(series) {
    const rows = [];
    for (let y = 0; y <= 5; y++) {
      const startM = y === 0 ? 0 : (y - 1) * 12 + 1;
      const endM = y === 0 ? 0 : y * 12;
      if (y === 0) {
        rows.push({
          year: 0,
          cashFlow: roundMoney(series.cf[0]),
          accountingResult: 0,
        });
        continue;
      }
      // Pełna precyzja składników; zaokrąglamy dopiero wynik roczny.
      const cashParts = [];
      const dep = [];
      const interest = [];
      const tax = [];
      const relief = [];
      const sParts = [];
      for (let m = startM; m <= endM; m++) {
        cashParts.push(series.cf[m]);
        const r = series.raw[m - 1];
        dep.push(r.depreciation);
        interest.push(r.interest);
        tax.push(r.tax);
        relief.push(r.relief);
        sParts.push(series.months[m - 1].benefitBeforeTax);
      }
      const S_rok = neumaierSum(sParts);
      const depSum = neumaierSum(dep);
      const interestSum = neumaierSum(interest);
      const taxSum = neumaierSum(tax);
      const reliefSum = neumaierSum(relief);
      const accounting = neumaierSum([S_rok, -depSum, -interestSum, -taxSum, reliefSum]);
      const tolAcc = floatTolerance([S_rok, depSum, interestSum, taxSum, reliefSum]);
      rows.push({
        year: y,
        cashFlow: roundMoney(snapToZero(neumaierSum(cashParts), floatTolerance(series.cf))),
        accountingResult: roundMoney(snapToZero(accounting, tolAcc)),
        detail: {
          S_rok: roundMoney(S_rok),
          depreciation: roundMoney(depSum),
          interest: roundMoney(interestSum),
          tax: roundMoney(taxSum),
          relief: roundMoney(reliefSum),
        },
      });
    }
    return rows;
  }

  function scenarioKeys(config) {
    return ['cautious', 'base', 'optimistic'];
  }

  function computeScenarioSummary(input, config, key) {
    const mult = config.scenarios[key].benefitMultiplier;
    const series = buildMonthlySeries(input, mult);
    const pb = paybackMonth(series, input.capexNetPln, series.monthlyBenefitBeforeTax);
    const cum5 = cumulativeAtMonth(series, HORIZON_MONTHS);
    const firstYear = firstYearNetCash(series);
    const own = series.initialOutlay;
    let roi5 = null;
    if (own > 0) roi5 = cum5 / own;
    return {
      key,
      label: config.scenarios[key].label,
      multiplier: mult,
      payback: pb,
      monthlyBenefitBeforeTax: series.monthlyBenefitBeforeTax,
      annualBenefitBeforeTax: series.annualBenefitBeforeTax,
      firstYearNetCash: firstYear,
      cumulative5Years: cum5,
      reliefMonths: series.reliefMonths,
      roi5Years: roi5,
      initialOutlay: own,
      series,
    };
  }

  function assertFiniteNumber(value, label) {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new Error('Nieskończony lub nieprawidłowy wynik obliczeń: ' + label);
    }
  }

  function assertScenarioFinite(summary, label) {
    assertFiniteNumber(summary.monthlyBenefitBeforeTax, label + '.monthlyBenefitBeforeTax');
    assertFiniteNumber(summary.annualBenefitBeforeTax, label + '.annualBenefitBeforeTax');
    assertFiniteNumber(summary.firstYearNetCash, label + '.firstYearNetCash');
    assertFiniteNumber(summary.cumulative5Years, label + '.cumulative5Years');
    assertFiniteNumber(summary.initialOutlay, label + '.initialOutlay');
    if (summary.roi5Years != null) assertFiniteNumber(summary.roi5Years, label + '.roi5Years');
    const ls = summary.series.leasing;
    if (ls) assertFiniteNumber(ls.monthlyAnnuity, label + '.leasing.monthlyAnnuity');
    for (let m = 0; m < HORIZON_MONTHS; m++) {
      assertFiniteNumber(summary.series.cumulative[m], label + '.cumulative[' + m + ']');
      const row = summary.series.months[m];
      assertFiniteNumber(row.netCashFlow, label + '.months[' + m + '].netCashFlow');
    }
  }

  function fullCalculation(input, config) {
    const base = computeScenarioSummary(input, config, 'base');
    const scenarios = {};
    for (const key of scenarioKeys(config)) {
      scenarios[key] = computeScenarioSummary(input, config, key);
    }
    assertScenarioFinite(base, 'base');
    for (const key of scenarioKeys(config)) {
      assertScenarioFinite(scenarios[key], 'scenarios.' + key);
    }
    const annualTableRows = annualTable(base.series);
    for (const row of annualTableRows) {
      assertFiniteNumber(row.cashFlow, 'annualTable.cashFlow');
      assertFiniteNumber(row.accountingResult, 'annualTable.accountingResult');
    }
    return {
      input,
      config,
      base,
      scenarios,
      annualTable: annualTableRows,
      chartPoints: scenarioKeys(config).map((key) => ({
        key,
        label: config.scenarios[key].label,
        points: buildChartCumulative(scenarios[key].series),
      })),
    };
  }

  function buildChartCumulative(series) {
    const cumulative = series.cumulative;
    const pts = [];
    for (let m = 0; m <= HORIZON_MONTHS; m++) {
      pts.push({ month: m, cumulative: cumulative[m] });
    }
    return pts;
  }

  // --- CSV (UTF-8 BOM, średnik, przecinek dziesiętny) ---

  function csvEscapeCell(value, forceText) {
    if (value === null || value === undefined) value = '';
    if (!forceText && typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
    let s = String(value);
    const withoutLeadingWs = s.replace(/^[\s\uFEFF]+/, '');
    const compactNum = withoutLeadingWs.replace(/\s/g, '');
    const isStrictNumber = !forceText && /^-?\d+([.,]\d+)?$/.test(compactNum);
    if (isStrictNumber) {
      return compactNum;
    }
    const dangerous = /^[=+\-@\t\r\n]/.test(withoutLeadingWs);
    if (dangerous) s = "'" + s;
    if (/[;"\n\r]/.test(s)) {
      s = '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function formatPlnNumber(n) {
    if (!Number.isFinite(n)) return '';
    const rounded = Math.round(n * 100) / 100;
    return String(rounded).replace('.', ',');
  }

  /** Mnożnik ROI (np. 9,44) → procent jak w UI (944,0). */
  function formatRoi5YearsPercent(roiMultiplier) {
    if (roiMultiplier == null || !Number.isFinite(roiMultiplier)) return '';
    const pct = Math.round(roiMultiplier * 1000) / 10;
    return pct.toFixed(1).replace('.', ',');
  }

  function buildCsv(result) {
    const lines = [];
    const sep = ';';
    const pushRow = (cells) => lines.push(cells.map((c) => csvEscapeCell(c)).join(sep));

    pushRow(['Kalkulator ROI automatyzacji — eksport']);
    pushRow(['Data', new Date().toISOString().slice(0, 10)]);
    pushRow([]);
    pushRow(['Założenia wejściowe']);
    const i = result.input;
    pushRow(['Zmiany', i.shifts]);
    pushRow(['Operatorzy na zmianę', i.operatorsPerShift]);
    pushRow(['Koszt etatu miesięcznie PLN', formatPlnNumber(i.monthlyEmployerCostPln)]);
    pushRow(['Dni robocze w roku', i.workingDaysPerYear]);
    pushRow(['CAPEX netto PLN', formatPlnNumber(i.capexNetPln)]);
    pushRow(['Finansowanie', i.financing === 'cash' ? 'Gotówka' : 'Leasing finansowy']);
    if (i.financing === 'leasing') {
      pushRow(['Wpłata własna %', formatPlnNumber(i.leasingDownPaymentPercent)]);
      pushRow(['Okres leasingu mies.', i.leasingMonths]);
      pushRow(['Koszt finansowania rocznie %', formatPlnNumber(i.annualFinancingCostPercent)]);
      pushRow(['Wykup %', formatPlnNumber(i.residualValuePercent)]);
    }
    pushRow(['Serwis i energia rocznie PLN', formatPlnNumber(i.annualServiceAndEnergyPln)]);
    pushRow(['Ukryte koszty pracy', i.includeHiddenLaborCosts ? 'Tak' : 'Nie']);
    pushRow(['Dodatkowy zysk roczny PLN', formatPlnNumber(i.additionalAnnualGainPln)]);
    pushRow(['Ulga na robotyzację', i.robotizationReliefEnabled ? 'Tak' : 'Nie']);
    if (i.robotizationReliefEnabled) {
      pushRow(['Start inwestycji (rok-miesiąc)', i.investmentStartYear + '-' + String(i.investmentStartMonth).padStart(2, '0')]);
    }
    pushRow(['Miesiące z dodatnią ulgą (z 60)', result.base.reliefMonths]);
    pushRow(['Stawka CIT %', formatPlnNumber(i.taxRatePercent)]);
    pushRow(['Stawka amortyzacji rocznie %', formatPlnNumber(i.linearDepreciationRatePercent)]);
    pushRow(['Udział kosztu kwalifikowanego %', formatPlnNumber(i.qualifiedCostSharePercent)]);
    pushRow([]);

    const b = result.base;
    pushRow(['KPI — scenariusz bazowy']);
    pushRow(['Korzyść roczna przed podatkiem PLN', formatPlnNumber(b.annualBenefitBeforeTax)]);
    pushRow(['Korzyść miesięczna przed podatkiem PLN', formatPlnNumber(b.monthlyBenefitBeforeTax)]);
    pushRow(['Nadwyżka pieniężna rok 1 PLN', formatPlnNumber(b.firstYearNetCash)]);
    pushRow(['Okres zwrotu miesiące', b.payback.label]);
    pushRow(['Skumulowany przepływ po 5 latach PLN', formatPlnNumber(b.cumulative5Years)]);
    if (b.roi5Years != null) pushRow(['ROI 5 lat %', formatRoi5YearsPercent(b.roi5Years)]);
    pushRow([]);

    pushRow(['Tabela roczna — scenariusz bazowy']);
    pushRow(['Rok', 'Przepływ pieniężny PLN', 'Wynik księgowy orientacyjnie PLN']);
    for (const row of result.annualTable) {
      pushRow([row.year, formatPlnNumber(row.cashFlow), formatPlnNumber(row.accountingResult)]);
    }
    pushRow([]);

    pushRow(['Porównanie scenariuszy']);
    pushRow(['Scenariusz', 'Mnożnik korzyści', 'Zwrot mies.', 'Korzyść roczna przed CIT', 'Nadwyżka rok 1', 'Skumulowany 5 lat', 'ROI 5 lat %']);
    for (const key of scenarioKeys(result.config)) {
      const s = result.scenarios[key];
      pushRow([
        s.label,
        formatPlnNumber(s.multiplier),
        s.payback.label,
        formatPlnNumber(s.annualBenefitBeforeTax),
        formatPlnNumber(s.firstYearNetCash),
        formatPlnNumber(s.cumulative5Years),
        s.roi5Years != null ? formatRoi5YearsPercent(s.roi5Years) : '—',
      ]);
    }

    const bom = '\uFEFF';
    return bom + lines.join('\r\n') + '\r\n';
  }

  return {
    HORIZON_MONTHS,
    validateInputs,
    hiddenCostsPerPosition,
    computeLaborBenefit,
    depreciationInMonth,
    leasingSchedule,
    leasingAnnuityPayment,
    buildMonthlySeries,
    paybackMonth,
    firstYearNetCash,
    cumulativeAtMonth,
    annualTable,
    fullCalculation,
    computeScenarioSummary,
    buildCsv,
    csvEscapeCell,
    roundMoney,
    parseNum,
    balanceIsNonNegative,
    buildCumulativeFromCf,
    neumaierSum,
    floatTolerance,
    countReliefMonths,
    RELIEF_LAST_YEAR,
    RELIEF_LAST_MONTH,
    MAX_CAPEX_PLN,
    MAX_ANNUAL_PLN,
  };
});