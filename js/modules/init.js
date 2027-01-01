// init.js - Maintenance Form module
// ===== PDF GENERATION =====
// Auto-load jsPDF on startup
window.addEventListener('DOMContentLoaded', () => { loadJsPDF().catch(() => {}); });

async function loadJsPDF() {
  if (typeof window.jspdf !== 'undefined' && window.jspdf.jsPDF) {
    window.jsPDF = window.jspdf.jsPDF;
    return window.jsPDF;
  }
  if (window.jsPDF && typeof window.jsPDF === 'function') {
    return window.jsPDF;
  }
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        s.integrity = 'sha512-qZvrmS2ekKPF2mSznTQsxqPgnpkI4DNTlrdUmTzrDgektczlKNRRhy5X5AAOnx5S09ydFYWWNSfcEqDTTHgtNA==';
        s.crossOrigin = 'anonymous';
        s.onload = () => {
          if (window.jspdf && window.jspdf.jsPDF) {
            window.jsPDF = window.jspdf.jsPDF;
            resolve(window.jsPDF);
          } else {
            reject(new Error('jspdf.jsPDF not found after load'));
          }
        };
        s.onerror = reject;
        document.head.appendChild(s);
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('jsPDF load timeout')), 30000))
    ]);
    return window.jsPDF;
  } catch (e) {
    const err = new Error('jsPDF failed to load — PDF generation unavailable: ' + e.message);
    console.error(err.message);
    window.jsPDF = null;
    throw err;
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function generatePDF() {
  await loadJsPDF();
  const { jsPDF } = window;
  if (!jsPDF || typeof jsPDF !== 'function') {
    const err = new Error('jsPDF not available — PDF generation failed');
    console.error(err.message);
    throw err;
  }

  try {
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });
    const pageWidth = doc.internal && doc.internal.pageSize && typeof doc.internal.pageSize.getWidth === 'function'
      ? doc.internal.pageSize.getWidth()
      : 612;
    const pageHeight = doc.internal && doc.internal.pageSize && typeof doc.internal.pageSize.getHeight === 'function'
      ? doc.internal.pageSize.getHeight()
      : 792;
    const margin = 45;
    const contentWidth = pageWidth - 2 * margin;
    let y = 30;

    // ----- Palette -----
    const NAVY = [20, 28, 58];
    const BLUE = [59, 130, 246];
    const BLUE_LIGHT = [219, 234, 254];
    const GRAY_BG = [248, 250, 252];
    const GRAY_LINE = [226, 232, 240];
    const GRAY_TEXT = [100, 110, 120];
    const INK = [26, 26, 46];
    const MUTED = [150, 150, 165];
    const GREEN = [34, 197, 94];
    const AMBER = [234, 179, 8];
    const RED = [239, 68, 68];
    const PURPLE = [168, 85, 247];
    const DASH = '-';

    const statusColor = (s) => {
      switch (s) {
        case 'completed': return GREEN;
        case 'partial':   return AMBER;
        case 'blocked':   return RED;
        case 'not_needed':return MUTED;
        default:          return BLUE;
      }
    };

    const tradeColor = (t) => {
      const tLow = String(t || '').toLowerCase();
      if (tLow.includes('electrical')) return BLUE;
      if (tLow.includes('hvac') || tLow.includes('heating') || tLow.includes('cooling')) return [234, 88, 12];
      if (tLow.includes('plumb') || tLow.includes('pipe')) return GREEN;
      if (tLow.includes('appliance')) return PURPLE;
      if (tLow.includes('pest')) return [20, 184, 166];
      if (tLow.includes('lock') || tLow.includes('key')) return MUTED;
      return BLUE;
    };

    const fmtDate = (ts) => {
      if (!ts) return DASH;
      try {
        return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      } catch(e) { return DASH; }
    };

    const drawBadge = (x, yPos, w, h, text, bgColor, textColor = [255, 255, 255], fontSize = 7) => {
      doc.setFillColor(bgColor[0], bgColor[1], bgColor[2]);
      doc.roundedRect(x, yPos, w, h, 2.5, 2.5, 'F');
      doc.setTextColor(textColor[0], textColor[1], textColor[2]);
      doc.setFontSize(fontSize);
      doc.setFont('helvetica', 'bold');
      doc.text(text, x + 3, yPos + h / 2 + 2.2);
    };

    const sectionHeader = (x, yPos, text, accent) => {
      doc.setFillColor(accent[0], accent[1], accent[2]);
      doc.roundedRect(x, yPos, 4, 12, 2, 2, 'F');
      doc.setFontSize(10.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(INK[0], INK[1], INK[2]);
      doc.text(text, x + 10, yPos + 9);
    };

    const checkPageBreak = (needed = 40) => {
      if (y + needed > pageHeight - 70) {
        if (y > 700) { doc.addPage(); y = 40; }
        if (y > 700) { doc.addPage(); y = 40; }
        doc.addPage();
        currentPage++;
        renderPageHeader(false);
        y = 48;
      }
    };

    const splitText = (text, width) => {
      if (typeof doc.splitTextToSize === 'function') {
        return doc.splitTextToSize(String(text), width);
      }
      return [String(text)];
    };

    const escapeHtml = (str) => {
      return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    };

    // ----- Collect data once -----
    let totalMinutes = 0;
    let completedCount = 0;
    let totalMedia = 0;
    let totalWaitMinutes = 0;
    const taskSummary = [];
    const allMaterials = [];
    const allNotes = [];

    tasks.forEach((task, i) => {
      const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
      const statusEl = document.getElementById('status-' + task.id);
      const status = statusEl ? statusEl.value || 'pending' : (ts.status || 'pending');
      const elapsedMin = Math.round((ts.timer && ts.timer.elapsed) ? ts.timer.elapsed / 60000 : 0);
      totalMinutes += elapsedMin;
      if (status === 'completed') completedCount++;

      const issueMedList = (ts.issueMedia && Array.isArray(ts.issueMedia)) ? ts.issueMedia.filter(m => !m.isBriefing) : [];
      const workMedList = (ts.workMedia && Array.isArray(ts.workMedia)) ? ts.workMedia : [];
      totalMedia += issueMedList.length + workMedList.length;

      if (ts.materials) allMaterials.push({ task: String(task.title || 'Task'), mat: String(ts.materials) });
      if (ts.notes) allNotes.push({ task: String(task.title || 'Task'), note: String(ts.notes) });

      taskSummary.push({
        num: i + 1,
        title: String(task.title || 'Task'),
        trade: String(task.trade || 'General'),
        status: status,
        time: elapsedMin,
        media: issueMedList.length + workMedList.length
      });
      });

      // ===== Translate Spanish materials/notes to English for PDF =====
      if (currentLang === 'es') {
      for (const item of allMaterials) {
        item.mat = await translateTextViaAPI(item.mat, 'en', 'es');
      }
      for (const item of allNotes) {
        item.note = await translateTextViaAPI(item.note, 'en', 'es');
      }
      }

      if (tripAccess && Array.isArray(tripAccess)) {
      tripAccess.forEach((trip) => {
        totalWaitMinutes += (trip.waitMinutes || 0);
      });
    }

    const totalPagesEstimate = 1; // placeholder, corrected at end
    let currentPage = 1;

    // ================= PAGE HEADER (every page) =================
    const renderPageHeader = (isFirstPage) => {
      y = 30;
      if (isFirstPage) {
        // Full hero banner
        doc.setFillColor(NAVY[0], NAVY[1], NAVY[2]);
        doc.roundedRect(0, 0, pageWidth, 78, 0, 0, 'F');
        doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]);
        doc.roundedRect(0, 78, pageWidth, 4, 0, 0, 'F');

        doc.setTextColor(255, 255, 255);
        doc.setFontSize(20);
        doc.setFont('helvetica', 'bold');
        doc.text('Task Completion Report', margin, 36);

        doc.setFontSize(10);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(190, 200, 220);
        doc.text('Professional Maintenance Report', margin, 50);

        doc.setFontSize(11);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255, 255, 255);
        const propText = String(CONFIG.propertyName || 'Property Report');
        doc.text(propText, margin, 64);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(200, 205, 220);
        doc.text(fmtDate(now()), pageWidth - margin, 64, { align: 'right' });

        y = 105;
      } else {
        // Compact header on continuation pages
        doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
        doc.setLineWidth(0.5);
        doc.line(0, 22, pageWidth, 22);
        doc.setFillColor(NAVY[0], NAVY[1], NAVY[2]);
        doc.rect(0, 22, pageWidth, 16, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(9.5);
        doc.setFont('helvetica', 'bold');
        doc.text('Task Completion Report - ' + String(CONFIG.propertyName || 'Property Report'), margin, 34);
        doc.setFontSize(8);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(200, 205, 220);
        doc.text(fmtDate(now()), pageWidth - margin, 34, { align: 'right' });

        y = 48;
      }
    };

    // ----- Render Page 1 header -----
    renderPageHeader(true);

    // ================= JOB DETAILS CARD =================
    checkPageBreak(100);
    doc.setFillColor(GRAY_BG[0], GRAY_BG[1], GRAY_BG[2]);
    doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
    doc.setLineWidth(0.5);
    doc.roundedRect(margin, y, contentWidth, 95, 6, 6, 'FD');
    doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]);
    doc.roundedRect(margin + 4, y + 8, 4, 79, 2, 2, 'F');

    sectionHeader(margin + 16, y + 18, 'Job Details', BLUE);

    const infoRows = [
      ['Technician:', String(CONFIG.techName || DASH), 'Property:', String(CONFIG.propertyName || DASH)],
      ['Address:', String(CONFIG.address || DASH), 'Unit:', String(CONFIG.unitNumber || DASH)],
      ['Trip:', String(tripNumber || '1'), 'Generated:', fmtDate(now())]
    ];

    let infoY = y + 38;
    infoRows.forEach(([l1, v1, l2, v2]) => {
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
      doc.text(l1, margin + 16, infoY);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(INK[0], INK[1], INK[2]);
      doc.text(v1, margin + 75, infoY);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
      doc.text(l2, margin + 260, infoY);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(INK[0], INK[1], INK[2]);
      doc.text(v2, margin + 315, infoY);

      infoY += 16;
    });

    y += 110;

    // ================= ACCESS LOG =================
    if (tripAccess && tripAccess.length) {
      checkPageBreak(55 + tripAccess.length * 14);
      doc.setFillColor(GRAY_BG[0], GRAY_BG[1], GRAY_BG[2]);
      doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
      doc.setLineWidth(0.5);
      doc.roundedRect(margin, y, contentWidth, 30 + (tripAccess.length * 14), 6, 6, 'FD');
      doc.setFillColor(BLUE[0], BLUE[1], BLUE[2]);
      doc.roundedRect(margin + 4, y + 8, 4, 14, 2, 2, 'F');

      sectionHeader(margin + 16, y + 16, 'Access Log', BLUE);

      doc.setFontSize(8.5);
      const statusLabels = { answered: 'Answered', no_answer: 'No Answer', not_home: 'Not Home', refused: 'Refused' };
      let accY = y + 34;
      tripAccess.forEach((trip) => {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(75, 85, 99);
        doc.text('Trip ' + String(trip.tripNumber || 1), margin + 16, accY);

        if (trip.entryTime) {
          const entryStr = fmtDate(trip.entryTime);
          // Validate method against allowlist to prevent XSS (defense-in-depth)
          const allowedMethods = ['phone', 'in_person', 'keybox', 'lockbox', 'other'];
          const methodLabel = allowedMethods.includes(trip.method) ? trip.method : (trip.method ? escapeHtml(trip.method) : DASH);
          const statusLabel = statusLabels[trip.tenantStatus] || trip.tenantStatus || DASH;
          const info = 'Entry: ' + entryStr + '  |  Waited: ' + String(trip.waitMinutes || 0) + 'm  |  Method: ' + methodLabel + '  |  Status: ' + statusLabel;
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(INK[0], INK[1], INK[2]);
          doc.text(info, margin + 100, accY);
        } else {
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(MUTED[0], MUTED[1], MUTED[2]);
          doc.text('Not completed', margin + 100, accY);
        }
        accY += 14;
      });
      y += 30 + (tripAccess.length * 14) + 10;
    }

    // ================= TASKS LOOP =================
    tasks.forEach((task, i) => {
      const ts = taskStates && taskStates[task.id] ? taskStates[task.id] : {};
      const statusEl = document.getElementById('status-' + task.id);
      const status = statusEl ? statusEl.value || DASH : (ts.status || DASH);
      const elapsedMin = Math.round((ts.timer && ts.timer.elapsed) ? ts.timer.elapsed / 60000 : 0);

      const issueMedList = (ts.issueMedia && Array.isArray(ts.issueMedia)) ? ts.issueMedia.filter(m => !m.isBriefing) : [];
      const workMedList = (ts.workMedia && Array.isArray(ts.workMedia)) ? ts.workMedia : [];

      // Estimate block height for page-break decision
      const issueLines = ts.issueDesc ? splitText(String(ts.issueDesc), contentWidth - 40).length : 0;
      const beforeRows = Math.ceil(issueMedList.length / 6);
      const afterRows = Math.ceil(workMedList.length / 6);
      const beforeH = issueMedList.length > 0 ? 14 + (beforeRows * 72) : 0;
      const afterH = workMedList.length > 0 ? 14 + (afterRows * 72) : 0;
      const matLines = ts.materials ? splitText(String(ts.materials), contentWidth - 40).length : 0;
      const noteLines = ts.notes ? splitText(String(ts.notes), contentWidth - 40).length : 0;
      const textH = (issueLines > 0 ? issueLines * 12 + 16 : 0) + (matLines > 0 ? matLines * 12 + 16 : 0) + (noteLines > 0 ? noteLines * 12 + 16 : 0);
      const blockH = 62 + 24 + beforeH + afterH + textH + 18;

      checkPageBreak(blockH + 15);

      // Task Card Container
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
      doc.setLineWidth(0.5);
      doc.roundedRect(margin, y, contentWidth, blockH, 6, 6, 'S');

      // Trade badge at top-right of card
      const tradeCol = tradeColor(task.trade);
      const tradeText = String(task.trade || 'General').toUpperCase();
      const tradeW = doc.getTextWidth(tradeText) + 14;
      drawBadge(pageWidth - margin - tradeW - 8, y + 10, tradeW, 16, tradeText, tradeCol);

      // Task number + title
      doc.setFontSize(11.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(INK[0], INK[1], INK[2]);
      doc.text(String(i + 1) + '. ' + String(task.title || 'Task'), margin + 16, y + 24);

      // Status badge
      const statusCol = statusColor(status);
      const statusText = String(status).replace('_', ' ').toUpperCase();
      const statusW = doc.getTextWidth(statusText) + 14;
      drawBadge(margin + 16, y + 36, statusW, 16, statusText, statusCol);

      // Time chip
      const timeText = String(elapsedMin) + ' min';
      const timeW = doc.getTextWidth(timeText) + 14;
      doc.setFillColor(GRAY_BG[0], GRAY_BG[1], GRAY_BG[2]);
      doc.roundedRect(pageWidth - margin - timeW - 8, y + 36, timeW, 16, 8, 8, 'F');
      doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
      doc.setFontSize(8);
      doc.setFont('helvetica', 'bold');
      doc.text(timeText, pageWidth - margin - timeW - 6, y + 36 + 10);

      y += 60;

      // Issue Description
      if (ts.issueDesc) {
        checkPageBreak(30);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
        doc.text('Issue Description', margin + 16, y);
        y += 11;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(INK[0], INK[1], INK[2]);
        const issueLinesArr = splitText(String(ts.issueDesc), contentWidth - 32);
        doc.text(issueLinesArr, margin + 16, y);
        y += issueLinesArr.length * 12 + 10;
      }

      // ===== Before Photos Gallery =====
      if (issueMedList.length > 0) {
        checkPageBreak(80);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
        doc.text('Before Photos', margin + 16, y);
        y += 12;

        let curX = margin + 16;
        let curY = y;
        const imgW = 58;
        const imgH = 58;
        const gap = 8;
        const maxPerRow = Math.floor((contentWidth - 32) / (imgW + gap));

        issueMedList.forEach((m, idx) => {
          if (!m.thumbDataUrl) return;
          try {
            if (idx > 0 && idx % maxPerRow === 0) {
              curX = margin + 16;
              curY += imgH + 10;
            }
            checkPageBreak(imgH + 12);
            curY = y;
            doc.addImage(m.thumbDataUrl, 'JPEG', curX, curY, imgW, imgH);
            doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
            doc.setLineWidth(0.5);
            doc.roundedRect(curX, curY, imgW, imgH, 3, 3, 'S');
            if (m.driveUrl) {
              doc.link(curX, curY, imgW, imgH, { url: m.driveUrl });
            }
            curX += imgW + gap;
          } catch (e) { console.warn("Photo add error:", e); }
        });
        y = curY + imgH + 10;
      }

      // ===== After Photos Gallery =====
      if (workMedList.length > 0) {
        checkPageBreak(80);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
        doc.text('After Photos', margin + 16, y);
        y += 12;

        let curX = margin + 16;
        let curY = y;
        const imgW2 = 58;
        const imgH2 = 58;
        const gap2 = 8;
        const maxPerRow2 = Math.floor((contentWidth - 32) / (imgW2 + gap2));

        workMedList.forEach((m, idx) => {
          if (!m.thumbDataUrl) return;
          try {
            if (idx > 0 && idx % maxPerRow2 === 0) {
              curX = margin + 16;
              curY += imgH2 + 10;
            }
            checkPageBreak(imgH2 + 12);
            curY = y;
            doc.addImage(m.thumbDataUrl, 'JPEG', curX, curY, imgW2, imgH2);
            doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
            doc.setLineWidth(0.5);
            doc.roundedRect(curX, curY, imgW2, imgH2, 3, 3, 'S');
            if (m.driveUrl) {
              doc.link(curX, curY, imgW2, imgH2, { url: m.driveUrl });
            }
            curX += imgW2 + gap2;
          } catch (e) { console.warn("Photo add error:", e); }
        });
        y = curY + imgH2 + 10;
      }

      // Materials
      if (ts.materials) {
        checkPageBreak(30);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
        doc.text('Materials Used', margin + 16, y);
        y += 11;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(INK[0], INK[1], INK[2]);
        const matLinesArr = splitText(String(ts.materials), contentWidth - 32);
        doc.text(matLinesArr, margin + 16, y);
        y += matLinesArr.length * 12 + 10;
      }

      // Technician Notes
      if (ts.notes) {
        checkPageBreak(30);
        doc.setFontSize(8.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(GRAY_TEXT[0], GRAY_TEXT[1], GRAY_TEXT[2]);
        doc.text('Technician Notes', margin + 16, y);
        y += 11;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(INK[0], INK[1], INK[2]);
        const noteLinesArr = splitText(String(ts.notes), contentWidth - 32);
        doc.text(noteLinesArr, margin + 16, y);
        y += noteLinesArr.length * 12 + 10;
      }

      y += 16; // gap between cards
    });

    // ================= SUMMARY SECTION (AT END) =================
    // Pass 1: simulate all y increments to compute exact content height
    let simY = y;
    simY += 18; // section header block
    simY += 56; // metrics grid (2 rows x 28)
    simY += 22; // table title (14) + header (8)
    simY += taskSummary.length * 11; // table rows
    simY += 8; // gap after table
    if (totalWaitMinutes > 0 || (tripAccess && tripAccess.length)) {
      simY += 22; // section title + padding
      simY += 10; // total wait line
      if (tripAccess && tripAccess.length) {
        simY += tripAccess.length * 8; // per-trip lines
      }
      simY += 4; // bottom padding
    }
    if (allMaterials.length > 0) {
      simY += 22; // section title + padding
      simY += allMaterials.length * 8; // per-material lines
      simY += 4; // bottom padding
    }
    simY += 12; // bottom padding (tightened from 16)
    const summaryContentH = simY - y;

    checkPageBreak(summaryContentH + 20);
    const summaryStartY = y;

    // Draw navy background with exact content height
    doc.setFillColor(NAVY[0], NAVY[1], NAVY[2]);
    doc.roundedRect(margin, summaryStartY, contentWidth, summaryContentH, 6, 6, 'F');

    sectionHeader(margin + 16, summaryStartY + 18, 'Job Summary', BLUE);

    // Metrics grid (2 rows x 3 cols)
    const metrics = [
      { label: 'Total Tasks', value: tasks.length },
      { label: 'Completed', value: completedCount, color: GREEN },
      { label: 'Pending', value: tasks.length - completedCount, color: RED },
      { label: 'Total Time', value: String(totalMinutes) + ' min', color: BLUE },
      { label: 'Wait Time', value: String(totalWaitMinutes) + ' min', color: PURPLE },
      { label: 'Photos', value: totalMedia, color: BLUE }
    ];

    const metricW = (contentWidth - 48) / 3;
    let metricX = margin + 16;
    let metricY = summaryStartY + 36;
    metrics.forEach((m, idx) => {
      if (idx > 0 && idx % 3 === 0) {
        metricX = margin + 16;
        metricY += 28;
      }
      doc.setFontSize(14);
      doc.setFont('helvetica', 'bold');
      const c = m.color || [255, 255, 255];
      doc.setTextColor(c[0], c[1], c[2]);
      doc.text(String(m.value), metricX, metricY);

      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(210, 215, 225);
      doc.text(m.label, metricX, metricY + 13);

      metricX += metricW + 6;
    });

    y = metricY + 28; // below metrics grid

    // Task Status Table
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(255, 255, 255);
    doc.text('Task Status & Time Breakdown', margin + 16, y);
    y += 14;

    const colX = [margin + 16, margin + 140, margin + 240, margin + 330, margin + 420];
    const colHeaders = ['#', 'Task', 'Trade', 'Status', 'Time'];
    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(170, 180, 200);
    colHeaders.forEach((h, i) => doc.text(h, colX[i], y));
    y += 8;

    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    taskSummary.forEach((t) => {
      const sCol = statusColor(t.status);
      doc.setTextColor(230, 235, 245);
      doc.text(String(t.num), colX[0], y);
      doc.text(t.title.substring(0, 26), colX[1], y);
      doc.text(t.trade.substring(0, 14), colX[2], y);
      doc.setTextColor(sCol[0], sCol[1], sCol[2]);
      doc.setFont('helvetica', 'bold');
      doc.text(String(t.status).toUpperCase(), colX[3], y);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(230, 235, 245);
      doc.text(String(t.time) + ' min', colX[4], y);
      y += 10; // tightened from 11
    });

    y += 8;

    // Waiting time detail
    if (totalWaitMinutes > 0 || (tripAccess && tripAccess.length)) {
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(190, 200, 220);
      doc.text('Waiting / Access Time', margin + 16, y);
      y += 10;
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(230, 235, 245);
      doc.text('Total wait time across all trips: ' + String(totalWaitMinutes) + ' min', margin + 26, y);
      y += 8;
      if (tripAccess && tripAccess.length) {
        tripAccess.forEach((trip) => {
          doc.text('Trip ' + String(trip.tripNumber || 1) + ': ' + String(trip.waitMinutes || 0) + ' min waited', margin + 26, y);
          y += 8;
        });
      }
      y += 4;
    }

    // Materials summary
    if (allMaterials.length > 0) {
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(190, 200, 220);
      doc.text('Materials / Supplies Used', margin + 16, y);
      y += 10;
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(230, 235, 245);
      allMaterials.forEach((m) => {
        doc.text('- ' + m.task + ': ' + m.mat.substring(0, 38), margin + 26, y);
        y += 8;
      });
      y += 4;
    }

    y += 10;

    // ================= DRIVE FOLDER LINK + SIGN-OFF (kept together) =================
    const signOffBlockH = (driveFolderPath ? 18 : 0) + 56; // drive folder + divider + sign-off
    checkPageBreak(signOffBlockH);

    if (driveFolderPath) {
      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(180, 190, 210);
      doc.text('Drive Folder:', margin + 16, y);
      doc.setTextColor(BLUE[0], BLUE[1], BLUE[2]);
      doc.setFont('helvetica', 'bold');
      const folderName = driveFolderPath.split('/').pop();
      doc.text(folderName, margin + 62, y);
      const folderId = driveFolderId || driveFolderPath.split('/').pop();
      const driveUrl = 'https://drive.google.com/drive/folders/' + folderId;
      const textWidth = doc.getTextWidth(folderName);
      doc.link(margin + 62, y - 3, textWidth + 6, 10, { url: driveUrl });
      y += 18;
    }

    doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
    doc.setLineWidth(0.5);
    doc.line(margin, y, pageWidth - margin, y);
    y += 14; // increased spacing before sign-off

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(255, 255, 255);
    doc.text('Technician Sign-off', margin + 16, y);

    y += 22;
    doc.setLineWidth(0.5);
    doc.line(margin, y, margin + 160, y);
    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(230, 235, 245);
    doc.text(String(CONFIG.techName || DASH), margin, y + 8);
    doc.text(fmtDate(now()), margin + 170, y + 8);

    y += 20; // tightened from 22

    // ================= FOOTER (on every page via addPage hook is complex; put on last page) =================
    const totalPages = doc.internal && typeof doc.internal.getNumberOfPages === 'function' ? doc.internal.getNumberOfPages() : 1;
    const footerY = pageHeight - 40;
    doc.setDrawColor(GRAY_LINE[0], GRAY_LINE[1], GRAY_LINE[2]);
    doc.setLineWidth(0.5);
    doc.line(margin, footerY, pageWidth - margin, footerY);

    doc.setFontSize(7.5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(MUTED[0], MUTED[1], MUTED[2]);
    doc.text(t('Generated by Task Completion Form - Professional Maintenance Report'), margin, footerY + 14);
    doc.text(t('Page') + ' ' + currentPage + ' ' + t('of') + ' ' + String(totalPages), pageWidth - margin, footerY + 14, { align: 'right' });

    return doc.output('datauristring');
  } catch (e) {
    console.error('PDF generation error:', e);
    window._pdfException = e.message + " | " + e.stack;
    const errMsg = e.message || e.toString() || 'Unknown error';
    const errEl = document.getElementById('pdfErrorMsg');
    const errPanel = document.getElementById('pdfError');
    if (errEl) errEl.textContent = errMsg;
    if (errEl && errPanel) errPanel.style.display = 'block';
    return '';
  }
}    async function submitForm() {
  const btn = document.getElementById('submitBtn');
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = t('Generating PDF…');

  try {
    // Ensure session is established (exchanges signed token for session cookies)
    // Required so requireCsrf can validate the x-csrf-token header
    try {
      await exchangeSignedToken();
    } catch (e) {
      console.warn('Session exchange skipped (session may already exist):', e.message);
    }

    const pdfDataUri = await generatePDF();
    if (!pdfDataUri) throw new Error('PDF generation failed');

    const base64 = pdfDataUri.split(',')[1];
    const safeProp = (CONFIG.propertyName || 'Job').replace(/[^a-z0-9_-]/gi, '_');
    const fileName = `Trip ${tripNumber} - ${safeProp} - Unit ${CONFIG.unitNumber || ''}.pdf`;

    const body = {
      pdfBase64: base64,
      fileName,
      chatId: CONFIG.chatId,
      technician: CONFIG.techName,
      address: CONFIG.address,
      unit: CONFIG.unitNumber,
      property: CONFIG.propertyName,
      driveFolderPath: driveFolderPath || '',
      tasks: tasks.map(t => ({ id: t.id, title: t.title, trade: t.trade }))
    };

    const csrfToken = readCookie(CSRF_COOKIE_NAME);
    const headers = { 'Content-Type': 'application/json' };
    if (csrfToken) headers['x-csrf-token'] = csrfToken;

    const res = await fetch(CONFIG.webhookUrl, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ ...body, token: signedToken || '' })
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    btn.textContent = t('Report Sent');
    btn.classList.add('btn-success');
    setTimeout(() => {
      btn.textContent = originalText;
      btn.classList.remove('btn-success');
      btn.disabled = false;
    }, 3000);
  } catch (e) {
    console.error('Submit error:', e);
    btn.textContent = t('Error — Retry');
    btn.disabled = false;
    setTimeout(() => { btn.textContent = originalText; }, 3000);
  }
}

// Voice input using Web Speech API (built into Chrome/Edge, no external deps, low resource usage)
const VoiceInput = (() => {
  let recognition = null;
  let activeFieldId = null;
  let activeBtn = null;
  let isListening = false;

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supported = Boolean(SpeechRecognition);

  if (supported) {
    recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = currentLang === 'es' ? 'es-ES' : 'en-US';

    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      const field = document.getElementById(activeFieldId);
      if (field) {
        field.value = transcript;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      stopListening();
    };

    recognition.onerror = () => { stopListening(); };
    recognition.onend = () => { isListening = false; updateBtn(); };
  }

  function updateBtn() {
    if (!activeBtn) return;
    if (isListening) {
      activeBtn.classList.add('listening');
      activeBtn.textContent = '🔴';
      activeBtn.disabled = true;
      activeBtn.setAttribute('aria-label', 'Voice input — listening');
    } else {
      activeBtn.classList.remove('listening');
      activeBtn.textContent = '🎤';
      activeBtn.disabled = false;
      activeBtn.setAttribute('aria-label', 'Voice input');
    }
  }

  function startListening(btn, fieldId) {
    if (!supported || !recognition || isListening) return;
    stopListening();
    activeFieldId = fieldId;
    activeBtn = btn;
    isListening = true;
    updateBtn();
    try { recognition.start(); } catch (e) { stopListening(); }
  }

  function stopListening() {
    isListening = false;
    activeFieldId = null;
    activeBtn = null;
    if (recognition) {
      try { recognition.stop(); } catch (e) {}
    }
    updateBtn();
  }

  return { supported, startListening, stopListening };
})();

// Global error handlers — write to loadingProgress so user can see what's stuck
window.addEventListener('error', (e) => {
  const el = document.getElementById('loadingProgress');
  if (el) el.textContent = 'JS ERROR: ' + (e.message || e) + ' @' + (e.filename || '?') + ':' + (e.lineno || '?');
  console.error('Uncaught JS error:', e);
});
window.addEventListener('unhandledrejection', (e) => {
  const el = document.getElementById('loadingProgress');
  if (el) el.textContent = 'UNHANDLED REJECTION: ' + String(e.reason || e);
  console.error('Unhandled rejection:', e.reason);
});

try {
  translateDOM();
} catch (e) {
  console.warn('translateDOM failed:', e);
}
init().catch(err => {
  console.error('Fatal initialization error:', err);
  showLoadingError(err);
});
