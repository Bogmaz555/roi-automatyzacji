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

  /** Tylko tolerancja błędu zmiennoprzecinkowego — nie maskuje rzeczywistego niedoboru groszowego. */
  const BALANCE_EPS = 1e-9;

  function roundMoney(n) {
    if (!Number.isFinite(n)) return NaN;
    return Math.round(n * 100) / 100;
  }

  function balanceIsNonNegative(x) {
    return x >= -BALANCE_EPS;
  }

  function parseNum(v) {
    if (v === '' || v === null || v === undefined) return NaN;
    if (typeof v === 'number') return v;
    const trimmed = String(v).trim();
    if (trimmed === '') return NaN;
    const n = Number(trimmed.replace(/\s/g, '').replace(',', '.'));
    return n;
  }

  function buildCumulativeFromCf(cf) {
    const cumulative = [cf[0]];
    let cum = cf[0];
    for (let m = 1; m <= HORIZON_MONTHS; m++) {
      cum += cf[m];
      cumulative[m] = cum;
    }
    return cumulative;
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
      !Number.isInteger(operatorsPerShift)
    ) {
      errors.push('Liczba operatorów na zmianę musi być liczbą całkowitą większą od zera.');
    }
    if (!Number.isFinite(monthlyEmployerCostPln) || monthlyEmployerCostPln < 0) errors.push('Koszt etatu musi być liczbą nieujemną.');
    if (
      !Number.isFinite(workingDaysPerYear) ||
      workingDaysPerYear < 1 ||
      workingDaysPerYear > 366 ||
      !Number.isInteger(workingDaysPerYear)
    ) {
      errors.push('Liczba dni roboczych w roku musi być liczbą całkowitą od 1 do 366.');
    }
    if (!Number.isFinite(capexNetPln) || capexNetPln < 0) errors.push('CAPEX musi być liczbą nieujemną.');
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
      if (!Number.isFinite(annualFinancingCostPercent) || annualFinancingCostPercent < 0) {
        errors.push('Roczny koszt finansowania musi być liczbą nieujemną.');
      }
    }
    if (!Number.isFinite(annualServiceAndEnergyPln) || annualServiceAndEnergyPln < 0) errors.push('Roczny koszt serwisu i energii musi być nieujemny.');
    if (!Number.isFinite(additionalAnnualGainPln)) {
      errors.push('Dodatkowy zysk roczny musi być liczbą.');
    } else if (additionalAnnualGainPln < 0) {
      errors.push('Dodatkowy zysk roczny nie może być ujemny (obniż korzyść suwakiem tylko w dół do zera).');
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
    const cit = input.taxRatePercent / 100;
    const share = input.qualifiedCostSharePercent / 100;
    return 0.5 * share * depK * cit;
  }

  function leasingSchedule(input) {
    const capex = input.capexNetPln;
    const down = (input.leasingDownPaymentPercent / 100) * capex;
    const buyout = (input.residualValuePercent / 100) * capex;
    const financed = capex - down;
    const n = input.leasingMonths;
    const r = input.annualFinancingCostPercent / 100 / 12;

    let payment;
    if (financed <= 0 && buyout <= 0) {
      payment = 0;
    } else if (r === 0) {
      payment = (financed - buyout) / n;
    } else {
      const pvBuyout = buyout / Math.pow(1 + r, n);
      payment = ((financed - pvBuyout) * r) / (1 - Math.pow(1 + r, -n));
    }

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
    let cumulative = -initialOutlay;

    const cf = [-initialOutlay];
    cf[0] = -initialOutlay;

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

      cumulative += netCf;
      months.push({
        month: m,
        benefitBeforeTax: S,
        depreciation: roundMoney(depK),
        interest: roundMoney(interestK),
        payment: roundMoney(paymentK),
        tax: roundMoney(taxK),
        relief: roundMoney(reliefK),
        netCashFlow: roundMoney(netCf),
        cumulativeCashFlow: cumulative,
        accountingProfit: roundMoney(S - depK - interestK - (taxK - reliefK)),
      });
      cf.push(netCf);
    }

    return {
      labor,
      leasing,
      initialOutlay,
      months,
      cf,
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

    const cumulative = buildCumulativeFromCf(series.cf);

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
    let sum = 0;
    for (let m = 1; m <= 12; m++) sum += series.cf[m];
    return sum;
  }

  function cumulativeAtMonth(series, m) {
    return buildCumulativeFromCf(series.cf)[m];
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
      let cash = 0;
      let dep = 0;
      let interest = 0;
      let tax = 0;
      let relief = 0;
      let Ssum = 0;
      for (let m = startM; m <= endM; m++) {
        cash += series.cf[m];
        const row = series.months[m - 1];
        dep += row.depreciation;
        interest += row.interest;
        tax += row.tax;
        relief += row.relief;
        Ssum += row.benefitBeforeTax;
      }
      const S_rok = Ssum;
      const accounting =
        S_rok - dep - interest - (tax - relief);
      rows.push({
        year: y,
        cashFlow: roundMoney(cash),
        accountingResult: roundMoney(accounting),
        detail: { S_rok: roundMoney(S_rok), depreciation: roundMoney(dep), interest: roundMoney(interest), tax: roundMoney(tax), relief: roundMoney(relief) },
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
      roi5Years: roi5,
      initialOutlay: own,
      series,
    };
  }

  function fullCalculation(input, config) {
    const base = computeScenarioSummary(input, config, 'base');
    const scenarios = {};
    for (const key of scenarioKeys(config)) {
      scenarios[key] = computeScenarioSummary(input, config, key);
    }
    return {
      input,
      config,
      base,
      scenarios,
      annualTable: annualTable(base.series),
      chartPoints: scenarioKeys(config).map((key) => ({
        key,
        label: config.scenarios[key].label,
        points: buildChartCumulative(scenarios[key].series),
      })),
    };
  }

  function buildChartCumulative(series) {
    const cumulative = buildCumulativeFromCf(series.cf);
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
    BALANCE_EPS,
  };
});