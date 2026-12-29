/* global RoiEngine */
(function () {
  'use strict';

  const plnFmt = new Intl.NumberFormat('pl-PL', {
    style: 'currency',
    currency: 'PLN',
    maximumFractionDigits: 0,
  });

  const numFmt = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 0 });

  const roiPctFmt = new Intl.NumberFormat('pl-PL', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

  function formatRoi5Years(roi) {
    if (roi == null) return '—';
    return roiPctFmt.format(roi * 100) + '%';
  }

  function formatPaybackTableCell(payback) {
    if (payback.month === 0) return '0 mies.';
    if (payback.month != null && payback.month > 0) return payback.month + ' mies.';
    return payback.label;
  }

  function cumulativeMilestoneLabel(month) {
    if (month === 0) return 'Start (mies. 0)';
    return 'Rok ' + month / 12 + ' (mies. ' + month + ')';
  }

  function chartYAxisUnitLabel(minY, maxY) {
    const span = Math.max(Math.abs(minY), Math.abs(maxY));
    if (span >= 1_000_000) return 'mln zł';
    if (span >= 10_000) return 'tys. zł';
    return 'zł';
  }

  function chartYScale(minY, maxY) {
    const span = Math.max(Math.abs(minY), Math.abs(maxY));
    if (span >= 1_000_000) return { divisor: 1_000_000, suffix: ' mln' };
    if (span >= 10_000) return { divisor: 1000, suffix: ' tys.' };
    return { divisor: 1, suffix: '' };
  }

  function formatChartY(val, scale) {
    const v = val / scale.divisor;
    const maxFrac = scale.divisor === 1_000_000 ? 1 : 0;
    return new Intl.NumberFormat('pl-PL', { maximumFractionDigits: maxFrac }).format(v) + scale.suffix;
  }

  let appConfig = null;
  let lastResult = null;

  const form = document.getElementById('calc-form');
  const errorsBox = document.getElementById('validation-errors');
  const leasingFields = document.getElementById('leasing-fields');
  const gainRange = form.querySelector('[name="additionalAnnualGainPln"]');
  const gainOutput = document.getElementById('gain-output');
  const taxMode = form.querySelector('[name="taxRateMode"]');
  const customTaxRow = document.getElementById('custom-tax-row');

  const resultsPanel = document.querySelector('.results-panel');
  const btnCsv = document.getElementById('btn-csv');
  const btnPrint = document.getElementById('btn-print');
  let resultsStale = false;
  let staleBanner = document.getElementById('results-stale-banner');
  if (!staleBanner) {
    staleBanner = document.createElement('p');
    staleBanner.id = 'results-stale-banner';
    staleBanner.className = 'results-stale';
    staleBanner.hidden = true;
    staleBanner.setAttribute('role', 'status');
    resultsPanel.insertBefore(staleBanner, resultsPanel.querySelector('.actions'));
  }

  function readForm() {
    const fd = new FormData(form);
    const shifts = Number(fd.get('shifts'));
    const mode = fd.get('taxRateMode');
    return {
      shifts,
      operatorsPerShift: fd.get('operatorsPerShift'),
      monthlyEmployerCostPln: fd.get('monthlyEmployerCostPln'),
      workingDaysPerYear: fd.get('workingDaysPerYear'),
      capexNetPln: fd.get('capexNetPln'),
      financing: fd.get('financing'),
      leasingDownPaymentPercent: fd.get('leasingDownPaymentPercent'),
      leasingMonths: fd.get('leasingMonths'),
      annualFinancingCostPercent: fd.get('annualFinancingCostPercent'),
      residualValuePercent: fd.get('residualValuePercent'),
      annualServiceAndEnergyPln: fd.get('annualServiceAndEnergyPln'),
      includeHiddenLaborCosts: fd.get('includeHiddenLaborCosts') === 'on',
      additionalAnnualGainPln: fd.get('additionalAnnualGainPln'),
      robotizationReliefEnabled: fd.get('robotizationReliefEnabled') === 'on',
      investmentStartYear: fd.get('investmentStartYear'),
      investmentStartMonth: fd.get('investmentStartMonth'),
      taxRateMode: mode,
      customTaxRatePercent: fd.get('customTaxRatePercent'),
      qualifiedCostSharePercent: fd.get('qualifiedCostSharePercent'),
      linearDepreciationRatePercent: fd.get('linearDepreciationRatePercent'),
    };
  }

  function setResultsStale(stale) {
    resultsStale = stale;
    resultsPanel.classList.toggle('results-outdated', stale);
    staleBanner.hidden = !stale;
    staleBanner.textContent = stale ? 'Wyniki nieaktualne — popraw dane wejściowe.' : '';
    btnCsv.disabled = stale;
    btnPrint.disabled = stale;
  }

  function resultHasNonFiniteValues(result) {
    const nums = [];
    for (const key of ['cautious', 'base', 'optimistic']) {
      const s = result.scenarios[key];
      nums.push(
        s.annualBenefitBeforeTax,
        s.monthlyBenefitBeforeTax,
        s.firstYearNetCash,
        s.cumulative5Years
      );
      if (s.roi5Years != null) nums.push(s.roi5Years);
    }
    for (const row of result.annualTable) {
      nums.push(row.cashFlow, row.accountingResult);
    }
    for (const series of result.chartPoints) {
      for (const p of series.points) nums.push(p.cumulative);
    }
    if (result.base.series.leasing) nums.push(result.base.series.leasing.monthlyAnnuity);
    return nums.some((n) => !Number.isFinite(n));
  }

  function showErrors(messages) {
    if (!messages.length) {
      errorsBox.hidden = true;
      errorsBox.innerHTML = '';
      return;
    }
    errorsBox.hidden = false;
    errorsBox.innerHTML = '<ul>' + messages.map((m) => '<li>' + escapeHtml(m) + '</li>').join('') + '</ul>';
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderKpis(base, input) {
    const grid = document.getElementById('kpi-grid');
    const leaseInfo =
      base.series.leasing && input.financing === 'leasing'
        ? '<div class="kpi"><div class="label">Orientacyjna rata leasingu</div><div class="value">' +
          plnFmt.format(base.series.leasing.monthlyAnnuity) +
          '</div></div>'
        : '';
    grid.innerHTML =
      kpi('Korzyść roczna przed podatkiem', plnFmt.format(base.annualBenefitBeforeTax)) +
      kpi('Korzyść miesięczna przed CIT', plnFmt.format(base.monthlyBenefitBeforeTax)) +
      kpi('Nadwyżka pieniężna — rok 1', plnFmt.format(base.firstYearNetCash)) +
      kpi('Okres zwrotu', base.payback.label + (base.payback.month === 0 ? ' mies.' : base.payback.month ? ' mies.' : '')) +
      kpi('Skumulowany przepływ po 5 latach', plnFmt.format(base.cumulative5Years)) +
      leaseInfo +
      kpi('ROI 5-letnie (względem nakładu na start)', formatRoi5Years(base.roi5Years));

    function kpi(label, value) {
      return '<div class="kpi"><div class="label">' + label + '</div><div class="value">' + value + '</div></div>';
    }
  }

  function renderScenarioTable(result) {
    const table = document.getElementById('scenario-table');
    table.querySelector('thead').innerHTML =
      '<tr><th>Scenariusz</th><th>Zwrot</th><th>Korzyść roczna przed CIT</th><th>Nadwyżka rok 1</th><th>Po 5 latach</th><th>ROI po 5 latach (%)</th></tr>';
    const keys = ['cautious', 'base', 'optimistic'];
    table.querySelector('tbody').innerHTML = keys
      .map((key) => {
        const s = result.scenarios[key];
        return (
          '<tr><td>' +
          escapeHtml(s.label) +
          '</td><td>' +
          escapeHtml(formatPaybackTableCell(s.payback)) +
          '</td><td>' +
          plnFmt.format(s.annualBenefitBeforeTax) +
          '</td><td>' +
          plnFmt.format(s.firstYearNetCash) +
          '</td><td>' +
          plnFmt.format(s.cumulative5Years) +
          '</td><td>' +
          formatRoi5Years(s.roi5Years) +
          '</td></tr>'
        );
      })
      .join('');
  }

  function renderCumulativeMilestones(series) {
    const hostId = 'cumulative-milestones';
    let host = document.getElementById(hostId);
    if (!host) {
      host = document.createElement('div');
      host.id = hostId;
      host.className = 'table-wrap';
      const chartHost = document.getElementById('chart-host');
      chartHost.insertAdjacentElement('afterend', host);
      const h = document.createElement('h3');
      h.className = 'milestone-heading print-hide-detail';
      h.textContent = 'Skumulowany przepływ w punktach rocznych (bazowy)';
      host.classList.add('print-hide-detail');
      host.before(h);
    }
    const months = [0, 12, 24, 36, 48, 60];
  const rows = months.map((m) => {
      const val = RoiEngine.cumulativeAtMonth(series, m);
      return '<tr><td>' + escapeHtml(cumulativeMilestoneLabel(m)) + '</td><td>' + plnFmt.format(val) + '</td></tr>';
    });
    host.innerHTML =
      '<table><thead><tr><th>Punkt w horyzoncie</th><th>Skumulowany przepływ</th></tr></thead><tbody>' +
      rows.join('') +
      '</tbody></table>';
  }

  function renderAnnualTable(rows) {
    const table = document.getElementById('annual-table');
    table.querySelector('thead').innerHTML =
      '<tr><th>Rok</th><th>Przepływ pieniężny</th><th>Wynik księgowy (orientacyjnie)</th></tr>';
    table.querySelector('tbody').innerHTML = rows
      .map(
        (r) =>
          '<tr><td>' +
          r.year +
          '</td><td>' +
          plnFmt.format(r.cashFlow) +
          '</td><td>' +
          plnFmt.format(r.accountingResult) +
          '</td></tr>'
      )
      .join('');
  }

  const MONTH_NAMES = [
    'styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec',
    'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień',
  ];

  function reliefSummaryText(input, reliefMonths) {
    if (!input.robotizationReliefEnabled) return 'Wyłączona (0 z 60 mies.)';
    return (
      'Włączona — dodatnia ulga w ' + reliefMonths + ' z 60 mies. (start: ' +
      MONTH_NAMES[input.investmentStartMonth - 1] + ' ' + input.investmentStartYear +
      ', do grudnia ' + RoiEngine.RELIEF_LAST_YEAR + ' r.)'
    );
  }

  function renderReliefNote(input, reliefMonths) {
    const note = document.getElementById('relief-months-note');
    note.textContent = input.robotizationReliefEnabled
      ? 'Miesiące z dodatnią ulgą: ' + reliefMonths + ' z 60 mies. horyzontu (do grudnia ' + RoiEngine.RELIEF_LAST_YEAR + ' r.).'
      : '';
  }

  function renderAssumptions(input, reliefMonths) {
    const dl = document.getElementById('assumptions-summary');
    const fin =
      input.financing === 'cash'
        ? 'Gotówka'
        : 'Leasing ' +
          input.leasingMonths +
          ' mies., wpłata ' +
          input.leasingDownPaymentPercent +
          '%, wykup ' +
          input.residualValuePercent +
          '%';
    const pctFmt = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2 });
    const items = [
      ['Zmiany / operatorzy', input.shifts + ' / ' + input.operatorsPerShift],
      ['Koszt etatu mies.', plnFmt.format(input.monthlyEmployerCostPln)],
      ['Dni robocze w roku', String(input.workingDaysPerYear)],
      ['CAPEX', plnFmt.format(input.capexNetPln)],
      ['Finansowanie', fin],
      ['Serwis i energia / rok', plnFmt.format(input.annualServiceAndEnergyPln)],
      ['Ukryte koszty pracy', input.includeHiddenLaborCosts ? 'Tak' : 'Nie'],
      ['Dodatkowy zysk roczny', plnFmt.format(input.additionalAnnualGainPln)],
      ['Ulga na robotyzację', reliefSummaryText(input, reliefMonths)],
      ['CIT', pctFmt.format(input.taxRatePercent) + '\u00a0%'],
      ['Amortyzacja rocznie', pctFmt.format(input.linearDepreciationRatePercent) + '\u00a0%'],
      ['Udział KUP (ulga)', pctFmt.format(input.qualifiedCostSharePercent) + '\u00a0%'],
    ];
    if (input.financing === 'leasing') {
      items.push(['Koszt finansowania / rok', pctFmt.format(input.annualFinancingCostPercent) + '\u00a0%']);
    }
    dl.innerHTML = items.map(([k, v]) => '<dt>' + escapeHtml(k) + '</dt><dd>' + escapeHtml(v) + '</dd>').join('');
  }

  function renderChart(chartData, paybackMonth) {
    const width = 720;
    const height = 280;
    const pad = { l: 78, r: 16, t: 44, b: 40 };
    const innerW = width - pad.l - pad.r;
    const innerH = height - pad.t - pad.b;

    let minY = 0;
    let maxY = 0;
    chartData.forEach((series) => {
      series.points.forEach((p) => {
        minY = Math.min(minY, p.cumulative);
        maxY = Math.max(maxY, p.cumulative);
      });
    });
    if (minY === maxY) maxY = minY + 1;

    const yScale = chartYScale(minY, maxY);

    const x = (m) => pad.l + (m / RoiEngine.HORIZON_MONTHS) * innerW;
    const y = (v) => pad.t + innerH - ((v - minY) / (maxY - minY)) * innerH;

    const colors = { cautious: '#c45c26', base: '#1b5e9d', optimistic: '#0d6b4d' };
    let paths = '';
    let legend = '';
    const legendY = 14;
    let lx = pad.l;
    chartData.forEach((s) => {
      const d = s.points.map((p, i) => (i ? 'L' : 'M') + x(p.month).toFixed(2) + ' ' + y(p.cumulative).toFixed(2)).join(' ');
      paths += '<path d="' + d + '" fill="none" stroke="' + colors[s.key] + '" stroke-width="2" />';
      legend +=
        '<text x="' + lx + '" y="' + legendY + '" fill="' + colors[s.key] + '" font-size="12" font-weight="600">' +
        escapeHtml(s.label) +
        '</text>';
      lx += 118;
    });

    const zeroY = y(0);
    let paybackMark = '';
    if (paybackMonth && paybackMonth > 0) {
      const baseSeries = chartData.find((c) => c.key === 'base');
      const pbPoint = baseSeries.points[paybackMonth];
      const cx = x(paybackMonth);
      const cy = y(pbPoint.cumulative);
      const label = 'Zwrot po ' + paybackMonth + ' mies.';
      let labelY = cy - 12;
      if (labelY < pad.t + 14) {
        labelY = height - pad.b + 22;
      } else if (Math.abs(labelY - zeroY) < 16) {
        labelY = Math.min(height - pad.b + 22, zeroY + 28);
      }
      const labelMargin = 6;
      const innerRight = width - pad.r - labelMargin;
      const innerLeft = pad.l + labelMargin;
      let labelX = cx;
      let labelAnchor = 'middle';
      const approxHalfWidth = label.length * 3.2;
      if (cx + approxHalfWidth > innerRight) {
        labelX = innerRight;
        labelAnchor = 'end';
      } else if (cx - approxHalfWidth < innerLeft) {
        labelX = innerLeft;
        labelAnchor = 'start';
      }
      const labelStroke =
        'paint-order="stroke" stroke="#fff" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"';
      paybackMark =
        '<line x1="' + cx + '" y1="' + zeroY + '" x2="' + cx + '" y2="' + cy + '" stroke="#1b5e9d" stroke-width="1.5" stroke-dasharray="3 2" opacity="0.85" />' +
        '<circle cx="' + cx + '" cy="' + cy + '" r="7" fill="#1b5e9d" stroke="#fff" stroke-width="2.5" />' +
        '<circle cx="' + cx + '" cy="' + cy + '" r="3" fill="#fff" />' +
        '<text x="' + labelX + '" y="' + labelY + '" text-anchor="' + labelAnchor + '" font-size="11" font-weight="600" fill="#1b5e9d" ' +
        labelStroke +
        '>' +
        escapeHtml(label) +
        '</text>';
    }

    const yearTicks = [0, 12, 24, 36, 48, 60];
    const xLabels = yearTicks
      .map((m) => {
        const label = m === 0 ? '0' : 'Rok ' + m / 12;
        return '<text x="' + x(m) + '" y="' + (height - 8) + '" text-anchor="middle" font-size="11">' + label + '</text>';
      })
      .join('');

    const yTicks = 5;
    let yLabels = '';
    for (let i = 0; i <= yTicks; i++) {
      const val = minY + ((maxY - minY) * i) / yTicks;
      const yy = y(val);
      yLabels +=
        '<line x1="' + pad.l + '" y1="' + yy + '" x2="' + (width - pad.r) + '" y2="' + yy + '" stroke="#e0e4ea" />' +
        '<text x="' + (pad.l - 8) + '" y="' + (yy + 4) + '" text-anchor="end" font-size="10">' +
        escapeHtml(formatChartY(val, yScale)) +
        '</text>';
    }

    const yAxisTitle = chartYAxisUnitLabel(minY, maxY);
    const yUnit =
      '<text class="chart-axis-unit" x="' +
      (pad.l - 10) +
      '" y="' +
      (pad.t - 26) +
      '" text-anchor="end" font-size="10" fill="#5a6578">' +
      escapeHtml(yAxisTitle) +
      '</text>';

    const title = 'Skumulowany przepływ gotówkowy — scenariusze (0–60 mies.)';
    const svg =
      '<svg viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-labelledby="chart-title"><title id="chart-title">' +
      escapeHtml(title) +
      '</title>' +
      yUnit +
      yLabels +
      '<line x1="' + pad.l + '" y1="' + zeroY + '" x2="' + (width - pad.r) + '" y2="' + zeroY + '" stroke="#333" stroke-dasharray="4 3" />' +
      paths +
      paybackMark +
      xLabels +
      '<g>' + legend + '</g></svg>';

    document.getElementById('chart-host').innerHTML = svg;
  }

  function renderFooter(cfg) {
    const el = document.getElementById('site-footer');
    el.innerHTML =
      '<p><strong>Zastrzeżenia:</strong> ' +
      escapeHtml(cfg.footer.disclaimer) +
      '</p><p>' +
      escapeHtml(cfg.footer.reliefNote) +
      ' ' +
      escapeHtml(cfg.footer.vatNote) +
      '</p><p>' +
      escapeHtml(cfg.footer.taxShieldNote) +
      '</p>';
  }

  function recalc() {
    if (!appConfig) return false;
    try {
      const raw = readForm();
      const validated = RoiEngine.validateInputs(raw);
      if (!validated.ok) {
        showErrors(validated.errors);
        lastResult = null;
        setResultsStale(true);
        return false;
      }
      showErrors([]);
      const result = RoiEngine.fullCalculation(validated.value, appConfig);
      if (resultHasNonFiniteValues(result)) {
        showErrors(['Wynik obliczeń jest nieprawidłowy (NaN lub nieskończoność). Sprawdź dane wejściowe.']);
        lastResult = null;
        setResultsStale(true);
        return false;
      }
      lastResult = result;
      setResultsStale(false);
      const base = lastResult.scenarios.base;
      renderKpis(base, validated.value);
      renderScenarioTable(lastResult);
      renderAnnualTable(lastResult.annualTable);
      renderAssumptions(validated.value, base.reliefMonths);
      renderReliefNote(validated.value, base.reliefMonths);
      renderChart(lastResult.chartPoints, base.payback.month);
      renderCumulativeMilestones(base.series);
      return true;
    } catch (err) {
      console.error(err);
      showErrors(['Błąd obliczeń. Szczegóły w konsoli przeglądarki.']);
      lastResult = null;
      setResultsStale(true);
      return false;
    }
  }

  function toggleLeasing() {
    const fin = form.financing.value;
    leasingFields.hidden = fin !== 'leasing';
  }

  function toggleTax() {
    customTaxRow.hidden = taxMode.value !== 'custom';
  }

  function toggleRelief() {
    document.getElementById('relief-period-fields').hidden = !form.robotizationReliefEnabled.checked;
  }

  function applyDefaults(cfg) {
    document.getElementById('app-title').textContent = cfg.appTitle;
    document.title = cfg.appTitle;
    document.getElementById('service-hint').textContent = cfg.serviceEnergyHint;
    const d = cfg.defaults;
    const shiftStr = String(d.shifts);
    form.querySelectorAll('input[name="shifts"]').forEach((inp) => {
      inp.checked = inp.value === shiftStr;
    });
    form.operatorsPerShift.value = d.operatorsPerShift;
    form.monthlyEmployerCostPln.value = d.monthlyEmployerCostPln;
    form.workingDaysPerYear.value = d.workingDaysPerYear;
    form.capexNetPln.value = d.capexNetPln;
    form.financing.value = d.financing;
    form.leasingDownPaymentPercent.value = d.leasingDownPaymentPercent;
    form.leasingMonths.value = d.leasingMonths;
    form.annualFinancingCostPercent.value = d.annualFinancingCostPercent;
    form.residualValuePercent.value = d.residualValuePercent;
    form.annualServiceAndEnergyPln.value = d.annualServiceAndEnergyPln;
    form.includeHiddenLaborCosts.checked = d.includeHiddenLaborCosts;
    gainRange.value = d.additionalAnnualGainPln;
    gainOutput.textContent = plnFmt.format(d.additionalAnnualGainPln);
    form.robotizationReliefEnabled.checked = d.robotizationReliefEnabled;
    form.investmentStartYear.value = d.investmentStartYear;
    form.investmentStartMonth.value = String(d.investmentStartMonth);
    toggleRelief();
    form.taxRateMode.value = d.taxRateMode || 'cit19';
    form.customTaxRatePercent.value = d.customTaxRatePercent;
    form.qualifiedCostSharePercent.value = d.qualifiedCostSharePercent;
    form.linearDepreciationRatePercent.value = d.linearDepreciationRatePercent;
    toggleLeasing();
    toggleTax();
    renderFooter(cfg);
  }

  form.addEventListener('input', () => {
    gainOutput.textContent = plnFmt.format(Number(gainRange.value));
    recalc();
  });
  form.addEventListener('change', () => {
    toggleRelief();
    toggleLeasing();
    toggleTax();
    recalc();
  });

  btnCsv.addEventListener('click', () => {
    if (!recalc() || !lastResult) return;
    const csv = RoiEngine.buildCsv(lastResult);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'roi-automatyzacji-' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  const printDateEl = document.getElementById('print-date');
  let printSnapshot = null;

  function formatPrintDate() {
    return (
      'Wygenerowano: ' + new Date().toLocaleString('pl-PL', { dateStyle: 'long', timeStyle: 'short' })
    );
  }

  function restoreAfterPrint() {
    if (printSnapshot) {
      printDateEl.hidden = printSnapshot.hidden;
      printDateEl.textContent = printSnapshot.text;
      printSnapshot = null;
    } else {
      printDateEl.hidden = true;
    }
  }

  window.addEventListener('beforeprint', () => {
    printSnapshot = { hidden: printDateEl.hidden, text: printDateEl.textContent };
    const ok = recalc();
    if (ok && lastResult) {
      printDateEl.hidden = false;
      printDateEl.textContent = formatPrintDate();
    } else {
      printDateEl.hidden = true;
      printDateEl.textContent = '';
    }
  });

  window.addEventListener('afterprint', restoreAfterPrint);

  btnPrint.addEventListener('click', () => {
    if (!recalc() || !lastResult) return;
    window.print();
  });

  fetch(window.location.pathname.includes('/web/') ? '../config.json' : './config.json')
    .then((r) => {
      if (!r.ok) throw new Error('Nie udało się wczytać konfiguracji');
      return r.json();
    })
    .then((cfg) => {
      appConfig = cfg;
      applyDefaults(cfg);
      recalc();
    })
    .catch((err) => {
      console.error(err);
      showErrors(['Nie udało się załadować pliku konfiguracji. Uruchom serwer Pythonem z katalogu projektu.']);
    });
})();