/**
 * Zolto Chart Parser — Phase 6 (Optimized)
 *
 * Converts token streams into structured Chart ASTs.
 */

import { chartNode, datasetNode, seriesNode, axisNode, legendNode, tooltipPlaceholderNode, animationPlaceholderNode } from './ast.js';
import { tokenizeChart, ChartTokenType } from './tokenizer.js';
import { parseCSV, parseTSV, parseJSONData } from './datasets.js';

const EOF_TOK = { type: ChartTokenType.EOF };

export function parseChart(bodyStr, headerStr = '') {
  let cleanBody = (bodyStr ?? '').trim();
  let cleanHeader = (headerStr ?? '').trim();

  if (cleanBody.startsWith('@chart')) {
    const firstNL = cleanBody.indexOf('\n');
    if (firstNL !== -1) {
      cleanHeader = cleanBody.slice(6, firstNL).trim();
      cleanBody = cleanBody.slice(firstNL + 1);
    } else {
      cleanHeader = cleanBody.slice(6).trim();
      cleanBody = '';
    }
    const lastNL = cleanBody.lastIndexOf('\n');
    const lastLine = lastNL === -1 ? cleanBody : cleanBody.slice(lastNL + 1);
    if (lastLine.trim() === '@/chart') {
      cleanBody = lastNL === -1 ? '' : cleanBody.slice(0, lastNL);
    }
  }

  const tokens = tokenizeChart(`@chart ${cleanHeader}\n${cleanBody}\n@/chart`);
  const tokLen = tokens.length;
  let pos = 0;

  function peek() { return pos < tokLen ? tokens[pos] : EOF_TOK; }
  function advance() { return tokens[pos++]; }
  function match(type) {
    if (pos < tokLen && tokens[pos].type === type) return tokens[pos++];
    return null;
  }

  const chartOpts = {
    title: null,
    subtitle: null,
    theme: 'light',
    width: 800,
    height: 450,
    responsive: true,
    animation: true,
    legend: true,
    colors: null,
    exportFormat: 'svg',
    accessibility: true,
    aria: null,
    attributes: {},
    datasets: [],
    axes: [],
    legendConfig: null,
    tooltipConfig: null,
    styleConfig: null,
    animationConfig: null,
    transformConfig: null,
    statsConfig: null,
  };

  let chartType = 'bar';

  if (tokLen > 0) {
    const firstTok = advance();
    if (firstTok.value === 'chart' || firstTok.type === ChartTokenType.OPEN_CHART) {
      const nt = peek().type;
      if (nt === ChartTokenType.IDENTIFIER || nt === ChartTokenType.CHART_TYPE) {
        chartType = advance().value.toLowerCase();
      }
    } else if (firstTok.type === ChartTokenType.IDENTIFIER) {
      chartType = firstTok.value.toLowerCase();
    }
  }

  // Inline header attributes
  while (pos < tokLen) {
    const pt = tokens[pos].type;
    if (pt === ChartTokenType.NEWLINE || pt === ChartTokenType.SECTION_HEADER || pt === ChartTokenType.EOF) break;
    const keyTok = advance();
    if (!keyTok || keyTok.type === ChartTokenType.NEWLINE) continue;
    const key = String(keyTok.value);

    if (match(ChartTokenType.EQUALS)) {
      const valTok = advance();
      let val = valTok ? valTok.value : true;

      if (valTok && valTok.type === ChartTokenType.LBRACKET) {
        const arrVals = [];
        while (pos < tokLen && tokens[pos].type !== ChartTokenType.RBRACKET && tokens[pos].type !== ChartTokenType.EOF) {
          const itemTok = advance();
          if (itemTok && itemTok.type !== ChartTokenType.COMMA) {
            arrVals.push(itemTok.value);
          }
        }
        match(ChartTokenType.RBRACKET);
        val = arrVals;
      }

      switch (key) {
        case 'title':         chartOpts.title = String(val); break;
        case 'subtitle':      chartOpts.subtitle = String(val); break;
        case 'theme':         chartOpts.theme = String(val); break;
        case 'width':         chartOpts.width = Number(val); break;
        case 'height':        chartOpts.height = Number(val); break;
        case 'responsive':    chartOpts.responsive = Boolean(val); break;
        case 'animation':     chartOpts.animation = Boolean(val); break;
        case 'legend':        chartOpts.legend = Boolean(val); break;
        case 'colors':        chartOpts.colors = Array.isArray(val) ? val : null; break;
        case 'id':            chartOpts.id = String(val); break;
        case 'export':        chartOpts.exportFormat = String(val); break;
        case 'accessibility': chartOpts.accessibility = Boolean(val); break;
        default:              chartOpts.attributes[key] = val; break;
      }
    } else {
      chartOpts.attributes[key] = true;
    }
  }

  const currentDataset = datasetNode('default');
  chartOpts.datasets.push(currentDataset);

  // Body sections
  while (pos < tokLen) {
    const pt = tokens[pos].type;
    if (pt === ChartTokenType.EOF || pt === ChartTokenType.CLOSE_CHART) break;
    const tok = advance();
    if (tok.type !== ChartTokenType.SECTION_HEADER) continue;

    const headerName = tok.value.toLowerCase();

    switch (headerName) {
      case 'labels:': {
        let line = '';
        let prevEndCol = -1;
        while (pos < tokLen) {
          const vt = tokens[pos].type;
          if (vt === ChartTokenType.SECTION_HEADER || vt === ChartTokenType.CLOSE_CHART || vt === ChartTokenType.EOF) break;
          const valTok = advance();
          if (valTok.type === ChartTokenType.NEWLINE) {
            if (line) { currentDataset.labels.push(line); line = ''; prevEndCol = -1; }
          } else {
            const text = String(valTok.value);
            if (prevEndCol !== -1 && valTok.column > prevEndCol) line += ' ';
            line += text;
            prevEndCol = valTok.column + (valTok.raw ?? text).length;
          }
        }
        if (line) currentDataset.labels.push(line);
        break;
      }
      case 'data:': {
        const dataVals = [];
        while (pos < tokLen) {
          const vt = tokens[pos].type;
          if (vt === ChartTokenType.SECTION_HEADER || vt === ChartTokenType.CLOSE_CHART || vt === ChartTokenType.EOF) break;
          const valTok = advance();
          if (valTok.type === ChartTokenType.NUMBER || typeof valTok.value === 'number') {
            dataVals.push(valTok.value);
          } else if (valTok.type === ChartTokenType.VARIABLE_REF) {
            currentDataset.metadata.variableRef = valTok.value;
          }
        }
        if (dataVals.length) {
          currentDataset.series.push(seriesNode('Values', dataVals));
        }
        break;
      }
      case 'series:': {
        let currentSeries = null;
        while (pos < tokLen) {
          const st = tokens[pos].type;
          if (st === ChartTokenType.SECTION_HEADER || st === ChartTokenType.CLOSE_CHART || st === ChartTokenType.EOF) break;
          const sTok = advance();
          if (sTok.type === ChartTokenType.HYPHEN) {
            currentSeries = seriesNode('Series ' + (currentDataset.series.length + 1));
            currentDataset.series.push(currentSeries);
          } else if (currentSeries && sTok.value === 'name') {
            match(ChartTokenType.COLON);
            const nameTok = advance();
            if (nameTok) currentSeries.name = String(nameTok.value);
          } else if (currentSeries && sTok.value === 'data') {
            match(ChartTokenType.COLON);
            const sData = [];
            while (pos < tokLen) {
              const nt = tokens[pos].type;
              if (nt === ChartTokenType.NEWLINE || nt === ChartTokenType.HYPHEN || nt === ChartTokenType.SECTION_HEADER || nt === ChartTokenType.EOF) break;
              const numTok = advance();
              if (numTok && numTok.type === ChartTokenType.NUMBER) sData.push(numTok.value);
            }
            currentSeries.data = sData;
          }
        }
        break;
      }
      case 'source:': {
        const srcTok = advance();
        let srcType = srcTok ? String(srcTok.value).toLowerCase() : 'csv';
        if (srcType.endsWith(':')) srcType = srcType.slice(0, -1);

        let curLine = '';
        let rawContent = '';
        while (pos < tokLen) {
          const lt = tokens[pos].type;
          if (lt === ChartTokenType.SECTION_HEADER || lt === ChartTokenType.CLOSE_CHART || lt === ChartTokenType.EOF) break;
          const lTok = advance();
          if (lTok.type === ChartTokenType.NEWLINE) {
            if (curLine) {
              rawContent = rawContent ? rawContent + '\n' + curLine : curLine;
              curLine = '';
            }
          } else if (srcType === 'json' && lTok.type === ChartTokenType.STRING) {
            curLine += JSON.stringify(lTok.value);
          } else if ((srcType === 'csv' || srcType === 'tsv') && lTok.type === ChartTokenType.STRING) {
            curLine += `"${lTok.value}"`;
          } else {
            curLine += lTok.raw || String(lTok.value);
          }
        }
        if (curLine) {
          rawContent = rawContent ? rawContent + '\n' + curLine : curLine;
        }

        const parsed = srcType === 'tsv' ? parseTSV(rawContent)
                     : srcType === 'json' ? parseJSONData(rawContent)
                     : parseCSV(rawContent);
        currentDataset.labels = parsed.labels;
        currentDataset.series = parsed.series;
        break;
      }
      case 'xaxis:':
      case 'yaxis:':
        chartOpts.axes.push(axisNode(headerName.slice(0, -1), headerName === 'xaxis:' ? 'bottom' : 'left'));
        break;
      case 'legend:':
        chartOpts.legendConfig = legendNode();
        break;
      case 'tooltip:':
        chartOpts.tooltipConfig = tooltipPlaceholderNode();
        break;
      case 'animation:':
        chartOpts.animationConfig = animationPlaceholderNode();
        break;
    }
  }

  return { ast: chartNode(chartType, chartOpts), diagnostics: [] };
}
