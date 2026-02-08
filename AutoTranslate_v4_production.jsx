/*
  AutoTranslate_v4_production.jsx

  本版新增（按你的 1/2/3 + 排版规则）：
  1) isPureSpecLayer：彻底避免“说明句/多行英文”被当成 spec 清理，导致无法命中翻译
  2) spec 英文固定短语自动替换：Only / Up to / Max（用于“规格+少量英文装饰词”）
  3) CSV 校验：自动输出疑似应翻但未命中的层（miss_log_XX.csv）
  4) 排版规则：避头尾法则（Kinsoku: JISWEAK）+ 宽松间距组合（Mojikumi Set 1 / 间距组合 1）
     - 仅在“翻译命中 + 输出含CJK”的 text 层上启用，避免误伤英文

  继承：
  - 字重等级保留（Regular/Medium/Semibold/Bold/Black）+ 保留 fauxBold/fauxItalic
  - 默认不强行 PointText -> ParagraphText（可开关）
  - 永远另存新文件，文件名带语言标识；并跳过已带语言后缀文件
*/

#target photoshop

// ================= 语言与输出配置 =================
var TARGET_LANG = "JP"; // JP / EN / KR / FR ...
var EXPORT_JPG = true;

// ================= 图层规则 =================
var RED_DOT_KEYWORDS = ["Red Dot", "red dot", "RedPoint", "red circle", "红点"];
var DELETE_RED_DOTS = false; // true=删除, false=隐藏

// ================= 安全开关 =================
var ENABLE_AUTO_WRAP_CONVERT = false;
// 仅对段落文本（ParagraphText）做“画板内收宽自动换行”，生产安全
var ENABLE_PARAGRAPH_AUTO_WRAP = false;
// 若实际是 Point Text（点文本）也允许在“翻译命中”时安全转换为段落文本并收宽换行
var ENABLE_POINTTEXT_AUTO_WRAP_CONVERT = false;
// 翻译命中时如溢出画板，自动触发换行（更保守，避免误伤英文）
var ENABLE_AUTO_WRAP_ON_TRANSLATION = true;
// 画板内边距（px）
var ARTBOARD_TEXT_PADDING = 40;
// 字符面板：度量标准（Kerning）= 视觉（Optical）
var ENABLE_OPTICAL_KERNING = false;

// ================= 前缀锚点匹配（解决换行/标点导致精确命中失败）=================
var ENABLE_PREFIX_FALLBACK = true;
var PREFIX_WORDS = 5;        // 取前 N 个词作为锚点
var MIN_PREFIX_WORDS = 4;    // 少于这个词数不启用（防止撞车）

var LOG_OVERFLOW_ONLY = true;

// ================= 字体候选（按字重等级）=================
var FONTS_REGULAR = ["NotoSansHans-Regular","NotoSansCJKsc-Regular","SourceHanSansSC-Regular","ArialMT"];
var FONTS_MEDIUM  = ["NotoSansHans-Medium","NotoSansCJKsc-Medium","SourceHanSansSC-Medium","ArialMT"];
var FONTS_SEMIBOLD= ["NotoSansHans-SemiBold","SourceHanSansSC-SemiBold","Arial-BoldMT"];
var FONTS_BOLD    = ["NotoSansHans-Bold","NotoSansHans-Black","NotoSansCJKsc-Bold","SourceHanSansSC-Bold","Arial-BoldMT"];
var FONTS_BLACK   = ["NotoSansHans-Black","NotoSansHans-Bold","SourceHanSansSC-Heavy","SourceHanSansSC-Bold","Arial-BoldMT"];
var FORCE_ALL_BOLD = false;

// ================= spec 英文固定短语替换（仅用于 spec 清理路径）=================
var SPEC_PHRASE_RULES = [
  // 只替换简单前缀，避免误伤整句英文文案
  { re: /^\s*Only\s+/i, rep: "" },        // "Only 3.5kg" -> "3.5kg"（如需“仅”，可在 CSV spec target 里控制）
  { re: /^\s*Up\s*to\s+/i, rep: "" },     // "Up to 10kg" -> "10kg"
  { re: /^\s*Max(?:imum)?\s+/i, rep: "" } // "Max 10kg" / "Maximum 10kg" -> "10kg"
];

// ================= 主流程 =================
function main() {
  var csvFile = File.openDialog("请选择翻译对照表 (CSV格式：type,source,target 或 source,target)", "*.csv");
  if (!csvFile) return;

  var translationData = loadCSV(csvFile); // key -> {type,target}
  if (!translationData) {
    alert("无法读取 CSV 文件或格式错误！");
    return;
  }

  var inputFolder = Folder.selectDialog("请选择包含 PSD/PSB 源文件的文件夹");
  if (!inputFolder) return;

  var fileList = inputFolder.getFiles(/\.(psd|psb)$/i);

  var filtered = [];
  for (var i = 0; i < fileList.length; i++) {
    var f = fileList[i];
    if (f instanceof File) {
      if (isAlreadyLocalizedFile(f.name)) continue;
      filtered.push(f);
    }
  }

  if (filtered.length === 0) {
    alert("没有可处理的源文件（可能都已带语言后缀，如 _" + TARGET_LANG + "）");
    return;
  }

  var outFolder = new Folder(inputFolder.fsName + "/output_" + TARGET_LANG);
  if (!outFolder.exists) outFolder.create();
  var logFile = new File(outFolder.fsName + "/verification_log_" + TARGET_LANG + ".csv");
  logFile.open("w");
  logFile.writeln("File Name,Layer Name,Detected Font,WeightClass,FauxBold,FauxItalic,Type,Original Key,Output Text,Status");

  // 3) CSV 校验：疑似应翻未命中
  var missFile = new File(outFolder.fsName + "/miss_log_" + TARGET_LANG + ".csv");
  missFile.open("w");
  missFile.writeln("File Name,Layer Name,Suspect Reason,Original Text,Normalized Key");

  for (var j = 0; j < filtered.length; j++) {
    processFile(filtered[j], translationData, logFile, missFile);
  }

  logFile.close();
  missFile.close();
  alert("处理完成！已输出语言版本：" + TARGET_LANG + "\n并生成 miss_log_" + TARGET_LANG + ".csv（疑似应翻未命中）");
}

// ================= 文件处理 =================
function processFile(fileObj, translationMap, logFile, missFile) {
  try {
    var doc = app.open(fileObj);

    processLayerSet(doc, translationMap, logFile, missFile, doc);

    if (EXPORT_JPG) {
      var saveOptionsJPG = new JPEGSaveOptions();
      saveOptionsJPG.quality = 10;
      var jpgFile = buildLangFilename(fileObj, TARGET_LANG, "jpg");
      doc.saveAs(jpgFile, saveOptionsJPG, true, Extension.LOWERCASE);
    }

    // ---------- 保存 PSD / PSB（自动处理 >2GB；PSB 源文件不尝试 PSD；超 2GB 加 _LARGE） ----------
    var savedAs = "PSD";
    var srcIsPSB = /\.psb$/i.test(fileObj.name);

    if (srcIsPSB) {
      var psbFileDirect = buildLangFilename(fileObj, TARGET_LANG, "psb");
      doc.saveAs(psbFileDirect, new PhotoshopSaveOptions(), true, Extension.LOWERCASE);
      savedAs = "PSB";
    } else {
      try {
        var psdFile = buildLangFilename(fileObj, TARGET_LANG, "psd");
        doc.saveAs(psdFile, new PhotoshopSaveOptions(), true, Extension.LOWERCASE);
        savedAs = "PSD";
      } catch (e) {
        var psbFile = buildLangFilename(fileObj, TARGET_LANG, "psb");
        var psbLargePath = psbFile.fsName.replace(/\.psb$/i, "_LARGE.psb");
        var psbLargeFile = new File(psbLargePath);

        doc.saveAs(psbLargeFile, new PhotoshopSaveOptions(), true, Extension.LOWERCASE);
        savedAs = "PSB_LARGE";
      }
    }

  } catch (e) {
    logFile.writeln(fileObj.name + ",ERROR,ERROR,ERROR,ERROR,ERROR,ERROR,ERROR,ERROR," + safeCSV(e.message));
  }
}

function buildLangFilename(originalFile, langTag, ext) {
  var baseName = originalFile.name.replace(/\.[^\.]+$/, "");
  var outFolder = new Folder(originalFile.path + "/output_" + langTag);
  if (!outFolder.exists) outFolder.create();
  return new File(outFolder.fsName + "/" + langTag + "_" + baseName + "." + ext);
}

function isAlreadyLocalizedFile(filename) {
  var base = filename.replace(/\.[^\.]+$/, "");
  return /_[A-Z]{2,3}$/.test(base);
}

// ================= 图层递归 =================
function processLayerSet(container, translationMap, logFile, missFile, doc) {
  for (var i = 0; i < container.layers.length; i++) {
    var layer = container.layers[i];

    if (isRedDotLayer(layer)) {
      if (DELETE_RED_DOTS) layer.remove();
      else layer.visible = false;
      continue;
    }

    if (layer.typename == "LayerSet") {
      processLayerSet(layer, translationMap, logFile, missFile, doc);
    } else if (layer.kind == LayerKind.TEXT) {
      processTextLayer(layer, translationMap, logFile, missFile, doc);
    }
  }
}

function isRedDotLayer(layer) {
  for (var i = 0; i < RED_DOT_KEYWORDS.length; i++) {
    if (layer.name.toLowerCase().indexOf(RED_DOT_KEYWORDS[i].toLowerCase()) !== -1) return true;
  }
  return false;
}

// =================【文本处理（核心）】=================
function processTextLayer(layer, translationMap, logFile, missFile, doc) {
  var textItem = layer.textItem;

  var originalText = textItem.contents;
  if (!originalText) return;

  var newText = originalText;

  // 保存原字体状态
  var originalFontName = "";
  var originalFauxBold = false;
  var originalFauxItalic = false;
  var originalPosition = null;
  try { originalFontName = textItem.font; } catch(e){}
  try { originalFauxBold = !!textItem.fauxBold; } catch(e){}
  try { originalFauxItalic = !!textItem.fauxItalic; } catch(e){}
  try { originalPosition = textItem.position; } catch(e){}

  var weightClass = getFontWeightClass(originalFontName, originalFauxBold);
  if (FORCE_ALL_BOLD) weightClass = "BOLD";

  // 翻译命中锁：只有命中翻译才允许换字体/日文排版
  var translationHit = false;
  var detectedType = ""; // text/spec/auto-spec/mixed
  var logStatus = "Skipped";

  // 生成 key 变体（用于全文匹配，修复换行拆词/不可见字符）
  var keyVariants = buildKeyVariants(originalText);
  var flatKey = keyVariants[0];

  // ---------- A) CSV: 全文命中（多 key 变体） ----------
  var csvItem = null;
  var hitKey = "";
  for (var kv = 0; kv < keyVariants.length; kv++) {
    var kTry = keyVariants[kv];
    csvItem = findTranslationItem(translationMap, kTry);
    if (csvItem) { hitKey = kTry; break; }
  }
  if (csvItem) {
    detectedType = csvItem.type || "text";
    if (detectedType === "spec") {
      newText = resolveSpecOutput(originalText, csvItem.target);
      translationHit = true;
      logStatus = (csvItem.target && trim(csvItem.target) !== "") ? "Success (CSV spec override)" : "Success (CSV spec cleanup)";
    } else {
      newText = csvItem.target;
      translationHit = true;
      logStatus = "Success (CSV full match)";
    }
  }
  // ---------- B) CSV: 逐行命中 ----------
  else {
    var lines = originalText.split(/\r\n|\r|\n/);
    var out = [];
    var lineModified = false;
    var anySpec = false;

    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];
      var cleanLine = trim(line);
      if (!cleanLine) { out.push(line); continue; }

      var item = null;
      var lineKeys = buildKeyVariants(cleanLine);
      for (var lk = 0; lk < lineKeys.length; lk++) {
        var k = lineKeys[lk];
        item = findTranslationItem(translationMap, k);
        if (item) break;
      }

      if (!item && j + 1 < lines.length) {
        var nextLine = trim(lines[j + 1]);
        if (nextLine) {
          var combined = cleanLine + " " + nextLine;
          var combinedKeys = buildKeyVariants(combined);
          for (var ck = 0; ck < combinedKeys.length; ck++) {
            item = findTranslationItem(translationMap, combinedKeys[ck]);
            if (item) {
              j += 1;
              break;
            }
          }
        }
      }

      if (item && item.type === "spec") {
        anySpec = true;
        out.push(resolveSpecOutput(line, item.target));
        lineModified = true;
        translationHit = true;
      } else if (item && (item.type === "text" || !item.type)) {
        out.push(item.target);
        lineModified = true;
        translationHit = true;
      } else {
        out.push(line);
      }
    }

    if (lineModified) {
      newText = out.join("\r");
      detectedType = anySpec ? "mixed" : "text";
      logStatus = "Success (CSV line match)";
    }
  }

  // ---------- B2) 前缀锚点匹配：精确命中失败后，用前 N 个词做唯一匹配 ----------
  if (!translationHit && ENABLE_PREFIX_FALLBACK) {
    // 只对“更像文案”的层启用（避免 spec 误替换）
    if (!isPureSpecLayer(originalText) && isTranslationSuspect(originalText)) {
      var pf = tryPrefixFallback(originalText, translationMap);
      if (pf.hit) {
        newText = pf.target;
        translationHit = true;
        detectedType = "text";
        logStatus = "Success (Prefix match: " + pf.prefix + ")";
      } else if (pf.matches > 1) {
        missFile.writeln(
          safeCSV(doc.name) + ",\"" + safeCSV(layer.name) + "\"," +
          "\"Prefix ambiguous (" + pf.matches + " matches)\"," +
          "\"" + safeCSV(originalText.replace(/[\r\n]+/g, "|")) + "\"," +
          "\"" + safeCSV(flatKey) + "\""
        );
      }
    }
  }

  // ---------- C) 未命中 CSV：自动识别 spec-like（关键：只对“纯 spec 层”生效） ----------
  // 1) 优先保护：说明句/多行英文 不走 auto-spec
  if (!translationHit) {
    if (isPureSpecLayer(originalText)) {
      detectedType = "auto-spec";
      newText = cleanupSpecText(originalText);
      if (newText !== originalText) logStatus = "Auto spec cleanup";
      else {
        // 没变化就不写回
        return;
      }
    } else {
      // 3) CSV 校验：疑似应翻但未命中
      if (isTranslationSuspect(originalText)) {
        missFile.writeln(
          safeCSV(doc.name) + ",\"" + safeCSV(layer.name) + "\"," +
          "\"Text-like but no CSV hit\"," +
          "\"" + safeCSV(originalText.replace(/[\r\n]+/g, "|")) + "\"," +
          "\"" + safeCSV(flatKey) + "\""
        );
      }
      // 不命中也继续走字体替换（不改内容）
      detectedType = "text";
      logStatus = "No CSV hit (Font only)";
    }
  }

  // ---------- 写回（仅当内容变化时） ----------
  var contentChanged = (newText !== originalText);
  if (contentChanged) {
    textItem.contents = newText;
    if (originalPosition) {
      try { textItem.position = originalPosition; } catch (e) {}
    }
  }

  // ---------- 字体/排版策略 ----------
  // spec 永远不换字体；text 只有命中翻译且输出含CJK才换
  // v9.4 在 v7 基础上恢复“字体按字重映射”的行为：仅替换字体家族，不做自动换行/排版规则
  // 字体需要统一：即使未命中翻译也要替换字体（仅按字重映射，不改内容）
  var allowTextTypography = (detectedType !== "spec" && detectedType !== "auto-spec");
  if (allowTextTypography && containsCJK(newText)) {
    // 仅按原字重映射替换字体（FONTS_* 列表），不做 kinsoku/mojikumi
    applyTargetFontByWeight(textItem, weightClass);
  }
  // 在所属画板内自动换行（生产安全）：
  // - ParagraphText：只收窄 width 触发自动换行（不改内容）
  // - PointText：仅在“翻译命中 + 溢出画板”时才转换为 ParagraphText 并收宽
  var autoWrapEnabled = (ENABLE_PARAGRAPH_AUTO_WRAP || ENABLE_POINTTEXT_AUTO_WRAP_CONVERT);
  var autoWrapOnHit = ENABLE_AUTO_WRAP_ON_TRANSLATION && translationHit;
  if ((autoWrapEnabled || autoWrapOnHit) && allowTextTypography) {
    try {
      var abRect = getArtboardRectForLayer(doc, layer);
      if (abRect) {
        // 先处理 ParagraphText
        if ((ENABLE_PARAGRAPH_AUTO_WRAP || autoWrapOnHit) && textItem.kind === TextType.PARAGRAPHTEXT) {
          if (isLayerOverflowArtboardRight(layer, abRect, ARTBOARD_TEXT_PADDING)) {
            var wrapped = autoWrapParagraphTextToArtboard(layer, abRect, ARTBOARD_TEXT_PADDING);
            if (wrapped) logStatus = (logStatus === "Skipped") ? "Auto wrap (Paragraph)" : (logStatus + " + AutoWrap(Paragraph)");
          }
        }
        // 再处理 PointText（安全转换）
        if ((ENABLE_POINTTEXT_AUTO_WRAP_CONVERT || autoWrapOnHit) && textItem.kind === TextType.POINTTEXT) {
          var converted = convertPointTextToParagraphAndWrap(layer, abRect, ARTBOARD_TEXT_PADDING);
          if (converted) logStatus = (logStatus === "Skipped") ? "Auto wrap (Point->Paragraph)" : (logStatus + " + AutoWrap(Point2Para)");
        }
      }
    } catch (e) {}
  }


  // 恢复 fauxBold/fauxItalic
  try { textItem.fauxBold = originalFauxBold; } catch(e){}
  try { textItem.fauxItalic = originalFauxItalic; } catch(e){}

  // 自动换行：默认不做
  if (ENABLE_AUTO_WRAP_CONVERT) {
    checkAndWrap(doc, layer);
  } else if (LOG_OVERFLOW_ONLY) {
    if (detectPotentialOverflow(doc, layer)) {
      logStatus = (logStatus === "Skipped") ? "Warning (Overflow)" : (logStatus + " + Warning(Overflow)");
    }
  }

  logFile.writeln(
    safeCSV(doc.name) + ",\"" + safeCSV(layer.name) + "\"," +
    safeCSV(originalFontName) + "," +
    weightClass + "," +
    originalFauxBold + "," +
    originalFauxItalic + "," +
    detectedType + "," +
    "\"" + safeCSV(flatKey) + "\"," +
    "\"" + safeCSV(newText.replace(/[\r\n]+/g, "|")) + "\"," +
    logStatus
  );
}

// ================= 1) isPureSpecLayer：保护说明句 =================
function isPureSpecLayer(text) {
  // 多行一律不当 spec（你图里的说明句就是多行）
  if (/[\r\n]/.test(text)) return false;

  var t = normalizeKey(text);
  if (!t) return false;

  // 含明显句子结构/介词/动词：不当 spec（避免 "adapt from low-angle..." 之类）
  if (/\b(from|to|with|for|adapt|bring|support|instantly|convenient|design|leveling|height|tripod|video)\b/i.test(t)) {
    return false;
  }

  // 再用原 spec-like 判断
  return isSpecLike(t);
}

// ================= spec-like 判断（底层）=================
function isSpecLike(text) {
  var t = normalizeKey(text);
  if (!t) return false;

  // 出现 >=2 个纯字母单词（>=3字母），更偏向语言文案
  var alphaWords = t.match(/\b[a-zA-Z]{3,}\b/g);
  if (alphaWords && alphaWords.length >= 2) return false;

  // 必须含数字
  if (!/\d/.test(t)) return false;

  // 允许字符（数字/符号/单位/引号）
  var allowed = /^[0-9\s\.\,\-–~×xX\/\:\+\(\)°'"%a-zA-Z\u00B0\u03BC\u00D7]+$/;
  if (!allowed.test(t)) return false;

  // 含单位/比例/范围符号：高置信 spec
  if (/(cm|mm|m\b|kg|g\b|lb|lbs|oz|in\b|inch|inches|ft|°|deg|%|x|×|\/|:)/i.test(t)) return true;

  // 数字占比高：兜底
  var digits = t.replace(/[^\d]/g, "").length;
  var total = t.replace(/\s/g, "").length;
  if (total > 0 && (digits / total) >= 0.25) return true;

  return false;
}

// ================= 2) spec 短语替换 + 公制优先清理 =================
function resolveSpecOutput(originalText, overrideTarget) {
  if (overrideTarget && trim(overrideTarget) !== "") return overrideTarget;
  return cleanupSpecText(originalText);
}

function applySpecPhraseRules(text) {
  var t = text;
  for (var i = 0; i < SPEC_PHRASE_RULES.length; i++) {
    t = t.replace(SPEC_PHRASE_RULES[i].re, SPEC_PHRASE_RULES[i].rep);
  }
  return t;
}

function cleanupSpecText(text) {
  var t = text;

  // 先做 spec 固定短语剥离（Only/Up to/Max）
  t = applySpecPhraseRules(t);

  // 公制/英制并存：只保留公制（174cm/68.5"、35cm / 13.8"）
  t = t.replace(/(\d+(\.\d+)?\s*cm)\s*\/\s*\d+(\.\d+)?\s*(("|in\b|inch|inches))/gi, "$1");
  t = t.replace(/(\d+(\.\d+)?\s*mm)\s*\/\s*\d+(\.\d+)?\s*(("|in\b|inch|inches))/gi, "$1");
  t = t.replace(/(\d+(\.\d+)?\s*m)\s*\/\s*\d+(\.\d+)?\s*(("|in\b|inch|inches))/gi, "$1");

  // 纯英制范围：整段删除（13.8"–68.5"）
  t = t.replace(/\d+(\.\d+)?\s*(("|in\b|inch|inches))\s*[-–~to]+\s*\d+(\.\d+)?\s*(("|in\b|inch|inches))/gi, "");

  // 单个英制：删除
  t = t.replace(/\d+(\.\d+)?\s*(("|in\b|inch|inches))/gi, "");

  // 其他英制单位（lb/oz）
  t = t.replace(/\d+(\.\d+)?\s*(lb|lbs|oz)\b/gi, "");

  // 清理残留符号/空格
  t = t.replace(/\s*\/\s*$/g, "");
  t = t.replace(/^\s*\/\s*/g, "");
  t = t.replace(/\s{2,}/g, " ");

  return trim(t);
}

// ================= 3) CSV 校验：疑似应翻未命中 =================
function isTranslationSuspect(text) {
  var t = normalizeKey(text);
  if (!t) return false;

  // 已含CJK：通常是已翻或不需翻，不列入
  if (containsCJK(t)) return false;

  // 太短的不算（避免 "ID:5201" 这种）
  if (t.length < 8) return false;

  // 含明显英文词（>=2个），且不是纯 spec
  var alphaWords = t.match(/\b[a-zA-Z]{3,}\b/g);
  if (alphaWords && alphaWords.length >= 2) {
    // 如果是纯 spec 层就不算（但这里多半不是，因为 alphaWords>=2）
    if (!isPureSpecLayer(text)) return true;
  }

  // 含句子标点/结构（更像文案）
  if (/[a-zA-Z].*\s+[a-zA-Z]/.test(t)) return true;

  return false;
}

// ================= 排版/检测 =================
function containsCJK(text) {
  return /[\u3000-\u303f\u3040-\u309f\u30a0-\u30ff\uff00-\uff9f\u4e00-\u9faf\u3400-\u4dbf]/.test(text);
}

// 避头尾法则 + 宽松间距组合（间距组合 1）
function applyTypographySettings(textItem) {
  try { textItem.kinsokuSet = KinsokuSet.JISWEAK; } catch (e) {}
  try { textItem.mojikumi = "间距组合 1"; } catch (e) { try { textItem.mojikumi = "Mojikumi Set 1"; } catch (e2) {} }
}

function detectPotentialOverflow(doc, layer) {
  try {
    if (layer.textItem.kind !== TextType.POINTTEXT) return false;
    var docWidth = doc.width.as("px");
    var margin = 50;
    var b = layer.bounds;
    var left = b[0].as("px");
    var right = b[2].as("px");
    if (left < margin || right > (docWidth - margin)) return true;
  } catch (e) {}
  return false;
}


// ================= 画板感知：段落文本自动换行（不改内容，只收窄宽度）=================
function getArtboardRectForLayer(doc, layer) {
  try {
    if (!doc.artboards || doc.artboards.length === 0) return null;

    var b = layer.bounds;
    var lx = b[0].as("px"), ly = b[1].as("px"), rx = b[2].as("px"), ry = b[3].as("px");
    var cx = (lx + rx) / 2;
    var cy = (ly + ry) / 2;

    for (var i = 0; i < doc.artboards.length; i++) {
      var ab = doc.artboards[i].artboardRect; // [left, top, right, bottom]
      var ax1 = ab[0].as("px"), ay1 = ab[1].as("px"), ax2 = ab[2].as("px"), ay2 = ab[3].as("px");
      if (cx >= ax1 && cx <= ax2 && cy >= ay1 && cy <= ay2) return ab;
    }
  } catch (e) {}
  return null;
}

function isLayerOverflowArtboardRight(layer, artboardRect, paddingPx) {
  try {
    var right = layer.bounds[2].as("px");
    var abRight = artboardRect[2].as("px");
    return right > (abRight - paddingPx);
  } catch (e) {}
  return false;
}

function autoWrapParagraphTextToArtboard(layer, artboardRect, paddingPx) {
  try {
    var textItem = layer.textItem;
    if (textItem.kind !== TextType.PARAGRAPHTEXT) return false;

    var b = layer.bounds;
    var left = b[0].as("px");
    var abLeft = artboardRect[0].as("px");
    var abRight = artboardRect[2].as("px");

    var newLeft = Math.max(left, abLeft + paddingPx);
    var newWidth = (abRight - paddingPx) - newLeft;

    // 极端保护：宽度太小就不动，避免把文本挤爆
    if (newWidth < 120) return false;

    // 不改内容，只改 position/width，让 PS 自己换行
    textItem.position = [new UnitValue(newLeft, "px"), textItem.position[1]];
    textItem.width = new UnitValue(newWidth, "px");
    return true;
  } catch (e) {}
  return false;
}


// 将 Point Text 安全转换为 Paragraph Text，并按画板收宽触发换行（仅在确实溢出时）
function convertPointTextToParagraphAndWrap(layer, artboardRect, paddingPx) {
  try {
    var ti = layer.textItem;
    if (ti.kind !== TextType.POINTTEXT) return false;

    var b = layer.bounds;
    var left = b[0].as("px");
    var top = b[1].as("px");
    var right = b[2].as("px");

    var abLeft = artboardRect[0].as("px");
    var abRight = artboardRect[2].as("px");

    var newLeft = Math.max(left, abLeft + paddingPx);
    var newWidth = (abRight - paddingPx) - newLeft;
    if (newWidth < 160) return false;

    // 只有在右侧确实超出画板时才转换
    if (right <= (abRight - paddingPx)) return false;

    // 转换为段落文本
    ti.kind = TextType.PARAGRAPHTEXT;

    // 设置段落框（不改内容）
    ti.position = [new UnitValue(newLeft, "px"), new UnitValue(top, "px")];
    ti.width = new UnitValue(newWidth, "px");
    ti.height = new UnitValue(2000, "px");
    return true;
  } catch (e) {}
  return false;
}

// 字符面板：度量标准 = 视觉（Optical Kerning）
function applyOpticalKerning(textItem) {
  try {
    textItem.autoKerning = AutoKernType.OPTICAL;
    return true;
  } catch (e) {}
  return false;
}

// ================= 前缀锚点匹配（prefix fallback）=================
function normalizeForPrefix(text) {
  var t = normalizeKey(text);
  t = t.replace(/[“”‘’]/g, "\"");
  t = t.replace(/[，。、；：！？]/g, " ");
  t = t.replace(/\s{2,}/g, " ");
  return trim(t);
}

function buildPrefixKeyFromText(text, nWords) {
  var t = normalizeForPrefix(text);
  if (!t) return "";
  var parts = t.split(" ");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    out.push(parts[i]);
    if (out.length >= nWords) break;
  }
  return trim(out.join(" ")).toLowerCase();
}

function countWords(text) {
  var t = normalizeForPrefix(text);
  if (!t) return 0;
  var parts = t.split(" ");
  var c = 0;
  for (var i = 0; i < parts.length; i++) if (parts[i]) c++;
  return c;
}

function buildPrefixIndex(translationMap) {
  var idx = {};
  try {
    if (!translationMap || !translationMap.__textEntries) return idx;
    for (var i = 0; i < translationMap.__textEntries.length; i++) {
      var e = translationMap.__textEntries[i];
      if (!e || !e.prefixKey) continue;
      if (!idx[e.prefixKey]) idx[e.prefixKey] = [];
      idx[e.prefixKey].push(e);
    }
  } catch (e) {}
  return idx;
}

function tryPrefixFallback(text, translationMap) {
  var res = { hit:false, target:"", matches:0, prefix:"" };
  if (!ENABLE_PREFIX_FALLBACK) return res;
  if (countWords(text) < MIN_PREFIX_WORDS) return res;

  var p = buildPrefixKeyFromText(text, PREFIX_WORDS);
  if (!p) return res;
  res.prefix = p;

  try {
    var idx = translationMap.__prefixIndex;
    if (!idx) {
      translationMap.__prefixIndex = buildPrefixIndex(translationMap);
      idx = translationMap.__prefixIndex;
    }
    if (!idx) return res;

    var list = idx[p] || [];
    if (list.length === 0) {
      for (var k = PREFIX_WORDS - 1; k >= MIN_PREFIX_WORDS; k--) {
        var pk = buildPrefixKeyFromText(text, k);
        if (idx[pk] && idx[pk].length > 0) {
          list = idx[pk];
          res.prefix = pk;
          break;
        }
      }
    }

    res.matches = list.length;
    if (list.length === 1) {
      res.hit = true;
      res.target = list[0].target;
      return res;
    }
  } catch (e) {}

  return res;
}


function checkAndWrap(doc, layer) {
  try {
    if (layer.textItem.kind !== TextType.POINTTEXT) return;

    var docWidth = doc.width.as("px");
    var margin = 50;
    var b = layer.bounds;
    var left = b[0].as("px");
    var right = b[2].as("px");

    if (left < margin || right > (docWidth - margin)) {
      layer.textItem.kind = TextType.PARAGRAPHTEXT;

      var originalWidth = Math.max(200, (right - left));
      var newLeft = Math.max(left, margin);
      var maxWidth = (docWidth - margin) - newLeft;
      var newWidth = Math.min(originalWidth, maxWidth);

      layer.textItem.position = [new UnitValue(newLeft, "px"), b[1]];
      layer.textItem.width = new UnitValue(newWidth, "px");
      layer.textItem.height = new UnitValue((b[3].as("px") - b[1].as("px") + 1000), "px");
    }
  } catch (e) {}
}

// ================= 字重识别与应用 =================
function getFontWeightClass(fontName, fauxBold) {
  try {
    if (fauxBold) return "BOLD";
    var n = (fontName || "");
    if (/Black|Heavy|Ultra/i.test(n)) return "BLACK";
    if (/Bold/i.test(n)) return "BOLD";
    if (/SemiBold|Semibold|Demi/i.test(n)) return "SEMIBOLD";
    if (/Medium/i.test(n)) return "MEDIUM";
    return "REGULAR";
  } catch(e) {
    return "REGULAR";
  }
}

function applyTargetFontByWeight(textItem, weightClass) {
  var list;
  switch (weightClass) {
    case "BLACK": list = FONTS_BLACK; break;
    case "BOLD": list = FONTS_BOLD; break;
    case "SEMIBOLD": list = FONTS_SEMIBOLD; break;
    case "MEDIUM": list = FONTS_MEDIUM; break;
    default: list = FONTS_REGULAR; break;
  }

  for (var i = 0; i < list.length; i++) {
    try { textItem.font = list[i]; return; } catch (e) {}
  }
  try { textItem.font = "ArialMT"; } catch(e2){}
}

// ================= CSV 工具（支持 type 列）=================
function loadCSV(file) {
  file.encoding = "UTF-8";
  file.open("r");
  var content = file.read();
  file.close();

  var lines = content.split(/\r\n|\r|\n/);
  var map = {};
  map.__textEntries = [];
  if (lines.length === 0) return map;

  // 检测表头：type,source,target
  var first = parseCSVLine(lines[0]);
  var hasHeader = false;
  var typeCol = -1, srcCol = -1, tgtCol = -1, prefixCol = -1;

  if (first.length >= 2) {
    for (var i = 0; i < first.length; i++) {
      var h = trim(String(first[i] || "")).toLowerCase();
      if (h === "type") typeCol = i;
      if (h === "source" || h === "src" || h === "key") srcCol = i;
      if (h === "target" || h === "tgt" || h === "value") tgtCol = i;
      if (h === "prefix") prefixCol = i;
    }
    if (srcCol >= 0 && tgtCol >= 0) hasHeader = true;
  }

  var startIdx = hasHeader ? 1 : 0;

  for (var r = startIdx; r < lines.length; r++) {
    var line = lines[r];
    if (!line) continue;

    var parts = parseCSVLine(line);
    if (parts.length < 2) continue;

    // 两列模式：source,target
    if (!hasHeader) {
      var key = normalizeKey(parts[0]);
      var val = parts[1];
      if (key) {
        map[key] = { type: "text", target: val };
        var lowerKey = String(key).toLowerCase();
        if (lowerKey !== key && !map[lowerKey]) map[lowerKey] = map[key];
        var pref = buildPrefixKeyFromText(parts[0], PREFIX_WORDS);
        if (pref) map.__textEntries.push({ key:key, type:"text", target:val, prefixKey: pref });
      }
      continue;
    }

    // 表头映射模式
    var tp = (typeCol >= 0 && typeCol < parts.length) ? trim(parts[typeCol]) : "text";
    var src = (srcCol >= 0 && srcCol < parts.length) ? parts[srcCol] : parts[0];
    var tgt = (tgtCol >= 0 && tgtCol < parts.length) ? parts[tgtCol] : parts[1];
    var prefRaw = (prefixCol >= 0 && prefixCol < parts.length) ? parts[prefixCol] : "";

    var k = normalizeKey(src);
    if (!k) continue;

    tp = (tp || "text").toLowerCase();
    if (tp !== "text" && tp !== "spec") tp = "text";

    map[k] = { type: tp, target: tgt };
    var lowerKey = String(k).toLowerCase();
    if (lowerKey !== k && !map[lowerKey]) map[lowerKey] = map[k];

    if (tp === "text") {
      var prefKey = (prefRaw && trim(prefRaw) !== "") ? buildPrefixKeyFromText(prefRaw, PREFIX_WORDS) : buildPrefixKeyFromText(src, PREFIX_WORDS);
      if (prefKey) map.__textEntries.push({ key:k, type:"text", target:tgt, prefixKey: prefKey });
    }
  }

  map.__prefixIndex = buildPrefixIndex(map);
  return map;
}


// ================= Key 变体（修复“换行拆词/不可见字符”导致无法命中）=================
function normalizeTextForKey(raw) {
  var t = String(raw || "");
  t = t.replace(/\r\n|\r/g, "\n");
  // 常见不可见字符
  t = t.replace(/\u00A0/g, " ");  // nbsp
  t = t.replace(/\u200B/g, "");   // zero-width space
  t = t.replace(/\u00AD/g, "");   // soft hyphen
  // 统一引号/破折号
  t = t.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  t = t.replace(/[–—]/g, "-");
  // 全角空格
  t = t.replace(/\u3000/g, " ");
  return t;
}

// 修复：字母/数字 + 换行 + 字母/数字 => 直接拼接（studio 被断成 stu↵dio）
function fixHardBreakInsideWord(t) {
  return String(t || "").replace(/([A-Za-z0-9])\n(?=[A-Za-z0-9])/g, "$1");
}

function pushUnique(arr, v) {
  if (!v) return;
  for (var i = 0; i < arr.length; i++) if (arr[i] === v) return;
  arr.push(v);
}

// 生成多种 key 变体：提升命中率（按顺序尝试）
function buildKeyVariants(rawText) {
  var base = normalizeTextForKey(rawText);

  // 变体1：换行当空格（原策略）
  var v1 = trim(base.replace(/\n+/g, " ").replace(/\s+/g, " "));

  // 变体2：修复“断词换行”后再压空格
  var v2src = fixHardBreakInsideWord(base);
  var v2 = trim(v2src.replace(/\n+/g, " ").replace(/\s+/g, " "));

  // 变体3：再压一次，减少异常空格
  var v3 = trim(v2.replace(/\s+/g, " "));

  var out = [];
  pushUnique(out, v1);
  pushUnique(out, v2);
  pushUnique(out, v3);
  return out;
}


function normalizeKey(text) {
  var tt = normalizeTextForKey(text);
  return trim(String(tt || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " "));
}
function trim(s) {
  return String(s || "").replace(/^\s+|\s+$/g, "");
}

function safeCSV(s) {
  return String(s || "").replace(/"/g, '""');
}

function parseCSVLine(str) {
  var arr = [];
  var quote = false;
  var c, col = '';
  for (var i = 0; i < str.length; i++) {
    c = str.charAt(i);
    if (quote) {
      if (c == '"') {
        if (i + 1 < str.length && str.charAt(i + 1) == '"') { col += '"'; i++; }
        else { quote = false; }
      } else { col += c; }
    } else {
      if (c == '"') quote = true;
      else if (c == ',') { arr.push(col); col = ''; }
      else { col += c; }
    }
  }
  arr.push(col);
  return arr;
}

function findTranslationItem(translationMap, key) {
  if (!key) return null;
  if (translationMap[key]) return translationMap[key];
  var lowerKey = String(key || "").toLowerCase();
  if (translationMap[lowerKey]) return translationMap[lowerKey];
  return null;
}

main();
