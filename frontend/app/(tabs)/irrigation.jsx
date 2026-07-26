// app/(tabs)/irrigation.jsx
import React, { useCallback, useMemo } from "react";
import {
  View, Text, TouchableOpacity, ScrollView, ActivityIndicator,
  Modal, FlatList, Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { BrandHeader } from "@components/BrandHeader";
import NotificationBell from "@components/NotificationBell";
import { useIrrigationNotifications } from "@hooks/useNotifications";
import { useLanguage } from "@context/LanguageContext";
import { translateCropName } from "@utils/cropNames";
import ETcHistory from "@components/ETcHistory";
import DepletionCurveChart from "@components/DepletionCurveChart";
import WeatherAlert from "@components/WeatherAlert";
import AutoRecommendation from "@components/AutoRecommendation";
import * as Notifications from "expo-notifications";
import { useIrrigationData, PERTE_PAR_MODE, DEFAULT_BESOINS } from "@hooks/useIrrigationData";
import { useIrrigationSession } from "@hooks/useIrrigationSession";
import { updateIrrigationBesoins } from "@utils/irrigationBesoinsStore";

if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

// ── UI-only constants ─────────────────────────────────────────────────────────
const MODE_EMOJI = {
  "goutte-à-goutte": "💧",
  aspersion: "💦",
  gravitaire: "🌊",
};
const SOL_EMOJIS = {
  sableux: "🏖️", limono_sableux: "🌾", limoneux: "🌱",
  argilo_limoneux: "🏔️", argileux: "🪨",
};
const LOCALE_MAP = { fr: "fr-FR", en: "en-US", ar: "ar", tn: "ar", tr: "tr-TR" };
const ALERT_TXT = {
  fr: { count: "culture(s) à irriguer aujourd'hui", tap: "Appuyez sur 🔔 pour les détails" },
  en: { count: "crop(s) to irrigate today",         tap: "Tap 🔔 for details" },
  ar: { count: "محصول(محاصيل) تحتاج للري اليوم",   tap: "اضغط على 🔔 للتفاصيل" },
  tn: { count: "زراعة(زراعات) تحتاج للسقي اليوم",   tap: "دوس على 🔔 للتفاصيل" },
  tr: { count: "bugün sulanacak bitki(ler)",         tap: "Detaylar için 🔔 ye dokunun" },
};

// ── Pure UI helpers ───────────────────────────────────────────────────────────
const fmtTemps = (minutes) =>
  minutes >= 60
    ? `${Math.floor(minutes / 60)}h${minutes % 60 > 0 ? String(minutes % 60).padStart(2, "0") : ""}`
    : `${minutes} min`;

// Afficher la durée journalière si la session totale > 12h
const fmtTempsSession = (besoins) => {
  const total = besoins.temps;
  const parJour = besoins.tempsParJour;
  if (total > 720 && parJour > 0) return fmtTemps(parJour);
  return fmtTemps(total);
};

const fmtDate = (date, t, lang) => {
  try {
    const diff = (Date.now() - new Date(date).getTime()) / 60000;
    if (diff < 1)    return t("irrigation.justNow");
    if (diff < 60)   return `${Math.floor(diff)} min`;
    if (diff < 1440) return `${Math.floor(diff / 60)} h`;
    return new Date(date).toLocaleDateString(LOCALE_MAP[lang] || "fr-FR", { day: "2-digit", month: "2-digit" });
  } catch { return t("irrigation.unknownDate"); }
};

const fmtAujourdhui = (lang) =>
  new Date().toLocaleDateString(LOCALE_MAP[lang] || "fr-FR", { weekday: "long", day: "numeric", month: "long" });

const fmtDateIrrig = (date, lang) => {
  if (!date) return fmtAujourdhui(lang);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = new Date(date); d.setHours(0, 0, 0, 0);
  const diff = Math.ceil((d - today) / 86400000);
  if (diff <= 0) return fmtAujourdhui(lang);
  return d.toLocaleDateString(LOCALE_MAP[lang] || "fr-FR", { weekday: "long", day: "numeric", month: "long" });
};

const PLANT_HERBS = [
  "tomate","poivron","piment","aubergine","concombre","courgette",
  "laitue","salade","melon","pastèque","fraise","haricot","pois",
  "carotte","oignon","ail","épinard","chou","brocoli","céleri",
  "fenouil","basilic","menthe","persil","coriandre","poireau",
  "navet","radis","betterave","artichaut","asperge","courge",
];

// ── Screen ────────────────────────────────────────────────────────────────────
export default function IrrigationPage() {
  const { t, language } = useLanguage();
  const lang = language || "fr";

  // ── Data hook — calculateNeeds(mode) accepts mode as argument ───────────────
  const {
    cultures,
    selectedCulture,
    loading,
    error,
    historyItems,
    loadingWeatherRegion,
    kcDynamique,
    kcStade,
    loadingKc,
    debitMissing,
    calculateNeeds,
    calculateNeedsForCulture,
    selectCulture,
    fetchCultures,
    fetchHistory,
    retry,
  } = useIrrigationData();

  // Refresh cultures whenever this tab comes into focus (e.g. after adding a culture)
  useFocusEffect(
    useCallback(() => {
      fetchCultures();
    }, [])
  );

  // ── Session hook — internally calls calculateNeeds(selectedMode) ─────────────
  const {
    selectedMode,
    isCompleted,
    completedNeeds,
    etcHistoryKey,
    cultureModalVisible,
    activeTab,
    exporting,
    exportingPDF,
    rainReduction,
    setCultureModalVisible,
    setActiveTab,
    setRainReduction,
    handleFaitPress,
    handleModeChange,
    exportIrrigation,
    handleExportPDF,
    resetCompletion,
  } = useIrrigationSession({
    selectedCulture,
    calculateNeeds,
    fetchHistory,
    fetchCultures,
    historyItems,
    cultures,
    t,
    lang,
  });

  // ── Notifications ───────────────────────────────────────────────────────────
  const { markRead, markAllRead } = useIrrigationNotifications(
    cultures ?? [], historyItems ?? [], null, lang,
  );

  // Générer les notifications depuis le bilan hydrique FAO-56 (plus fiable que la météo seule)
  const notifications = useMemo(() => {
    if (!cultures?.length) return [];
    const today = new Date().toISOString().slice(0, 10);
    return cultures.map((c) => {
      try {
        const b = calculateNeedsForCulture(c, "goutte-à-goutte");
        if (!b) return null;
        const id = `${c._id}-${today}`;
        if (b.isIrrigationDue && b.stockDue) {
          return {
            id, type: "urgent", read: false,
            title: {
              fr: `🚨 Irrigation requise — ${c.nom}`,
              en: `🚨 Irrigation required — ${c.nom}`,
              ar: `🚨 الري مطلوب — ${c.nom}`,
              tr: `🚨 Sulama gerekli — ${c.nom}`,
            }[lang] || `🚨 Irrigation requise — ${c.nom}`,
            message: {
              fr: `Stock ${b.W_current?.toFixed(0)} mm / ${b.W_cc?.toFixed(0)} mm · Déficit ${b.deficitMm} mm · ${b.eauM3} m³ à apporter`,
              en: `Stock ${b.W_current?.toFixed(0)} mm / ${b.W_cc?.toFixed(0)} mm · Deficit ${b.deficitMm} mm · ${b.eauM3} m³ needed`,
              ar: `المخزون ${b.W_current?.toFixed(0)} مم · العجز ${b.deficitMm} مم`,
              tr: `Stok ${b.W_current?.toFixed(0)} mm · Açık ${b.deficitMm} mm`,
            }[lang] || `Déficit ${b.deficitMm} mm`,
            time: c.parcelle || "",
          };
        }
        if (b.isIrrigationDue) {
          return {
            id, type: "warning", read: false,
            title: {
              fr: `💧 À irriguer — ${c.nom}`,
              en: `💧 Irrigate — ${c.nom}`,
              ar: `💧 اسقِ الآن — ${c.nom}`,
              tr: `💧 Sulama zamanı — ${c.nom}`,
            }[lang] || `💧 À irriguer — ${c.nom}`,
            message: {
              fr: `Fréquence ${b.frequenceJours}j · ETc ${b.etc} mm/j · ${b.eauM3} m³`,
              en: `Freq ${b.frequenceJours}d · ETc ${b.etc} mm/d · ${b.eauM3} m³`,
              ar: `تواتر ${b.frequenceJours}ي · ETc ${b.etc} مم/ي`,
              tr: `Sıklık ${b.frequenceJours}g · ETc ${b.etc} mm/g`,
            }[lang] || `ETc ${b.etc} mm/j`,
            time: c.parcelle || "",
          };
        }
        return null;
      } catch { return null; }
    }).filter(Boolean);
  }, [cultures, historyItems, lang]);

  const urgentCount = notifications.filter((n) => !n.read && (n.type === "urgent" || n.type === "warning")).length;

  const getModeLabel = (mode) => {
    if (mode === "goutte-à-goutte") return t("irrigation.drip") || "Goutte-à-goutte";
    if (mode === "aspersion")       return t("irrigation.sprinkler") || "Aspersion";
    return t("irrigation.gravity") || "Gravitaire";
  };

  const getPlantUnit = (cropName) => {
    if (!cropName) return t("irrigation.plantTree");
    const n = cropName.toLowerCase();
    if (PLANT_HERBS.some((h) => n.includes(h))) return t("irrigation.plantPlant");
    if (n.includes("vigne") || n.includes("raisin")) return t("irrigation.plantVine");
    return t("irrigation.plantTree");
  };

  const getSolLabel = (typeSol) => {
    if (!typeSol) return "";
    const nom = t(`cultures.modal.soilTypes.${typeSol}.nom`);
    const emoji = SOL_EMOJIS[typeSol] || "";
    return nom ? `${nom} ${emoji}` : typeSol;
  };

  const handleSelectCulture = (culture) => {
    selectCulture(culture);
    resetCompletion();
    setCultureModalVisible(false);
  };

  // ── Loading / error guards ──────────────────────────────────────────────────
  if (loading)
    return (
      <SafeAreaView className="flex-1 bg-gray-50 items-center justify-center">
        <ActivityIndicator size="large" color="#16a34a" />
      </SafeAreaView>
    );

  if (error && cultures.length === 0)
    return (
      <SafeAreaView className="flex-1 bg-gray-50 items-center justify-center p-5">
        <Ionicons name="alert-circle" size={48} color="#ef4444" />
        <Text className="mt-4 text-base text-gray-500 text-center">{error}</Text>
        <TouchableOpacity
          className="mt-5 bg-green-600 px-5 py-3 rounded-2xl"
          onPress={retry}
        >
          <Text className="text-white font-semibold">{t("common.retry")}</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );

  const besoins    = selectedCulture ? calculateNeeds(selectedMode, rainReduction) : DEFAULT_BESOINS;

  // Synchronous render-time write: store always matches what the UI shows.
  // Must NOT gate on besoins.eauM3 !== "0.00" — a sufficient reserve (no
  // irrigation needed today) is a valid, real result with eauM3 == "0.00",
  // and skipping the write left the AI chat reading a stale/prior snapshot.
  if (selectedCulture && !loadingKc && !loadingWeatherRegion && parseFloat(besoins.et0) > 0) {
    updateIrrigationBesoins(selectedCulture._id, selectedCulture.nom, besoins);
  }

  const alertTxt   = ALERT_TXT[lang] || ALERT_TXT.fr;
  // Not gated on eauMm !== "0.0" — a sufficient reserve (eauMm == "0.0") is a
  // valid result and the advice card must still show it (stock bar, next
  // irrigation date) instead of disappearing entirely.
  const hasData    = selectedCulture && parseFloat(besoins.et0) > 0;
  const moisActuel = new Date().toLocaleDateString(LOCALE_MAP[lang] || "fr-FR", { month: "short" });
  const plantUnit  = getPlantUnit(selectedCulture?.nom);

  const statusColor = besoins.isIrrigationDue
    ? (besoins.stockDue ? "#dc2626" : "#1d4ed8")
    : "#059669";
  const statusBg = besoins.isIrrigationDue
    ? (besoins.stockDue ? "bg-red-50" : "bg-blue-50")
    : "bg-emerald-50";
  const statusIconBg = besoins.isIrrigationDue
    ? (besoins.stockDue ? "bg-red-100" : "bg-blue-100")
    : "bg-emerald-100";
  const statusTextClr = besoins.isIrrigationDue
    ? (besoins.stockDue ? "text-red-700" : "text-blue-700")
    : "text-emerald-700";

  return (
    <SafeAreaView className="flex-1 bg-gray-50">
      <BrandHeader
        title={t("irrigation.title")}
        right={
          <View className="flex-row items-center gap-2">
            {historyItems.length > 0 && (
              <TouchableOpacity
                className="flex-row items-center gap-1 bg-green-50 border border-green-200 px-2.5 py-1.5 rounded-full"
                onPress={exportIrrigation} activeOpacity={0.8} disabled={exporting}
              >
                {exporting ? <ActivityIndicator size="small" color="#16a34a" /> : (
                  <>
                    <Ionicons name="download-outline" size={15} color="#16a34a" />
                    {Platform.OS === "web" && (
                      <Text className="text-[12px] font-bold text-green-600">{t("irrigation.exporter")}</Text>
                    )}
                  </>
                )}
              </TouchableOpacity>
            )}
            <TouchableOpacity
              className="flex-row items-center gap-1 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-full"
              onPress={handleExportPDF} activeOpacity={0.8} disabled={exportingPDF}
            >
              {exportingPDF ? <ActivityIndicator size="small" color="#d97706" /> : (
                <>
                  <Ionicons name="document-text-outline" size={15} color="#d97706" />
                  <Text className="text-[12px] font-bold text-amber-600">PDF</Text>
                </>
              )}
            </TouchableOpacity>
            <NotificationBell
              notifications={notifications ?? []}
              onMarkRead={markRead}
              onMarkAllRead={markAllRead}
              lang={lang}
            />
          </View>
        }
      />

      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 36, paddingTop: 12 }}
        showsVerticalScrollIndicator={false}
      >
        {urgentCount > 0 && (
          <View className="flex-row items-center gap-2.5 bg-red-50 border border-red-100 rounded-2xl px-4 py-3 mb-3">
            <View className="w-8 h-8 rounded-full bg-red-100 items-center justify-center">
              <Ionicons name="alert" size={15} color="#dc2626" />
            </View>
            <View className="flex-1">
              <Text className="text-[13px] font-bold text-red-600">{urgentCount} {alertTxt.count}</Text>
              <Text className="text-[11px] text-red-400 mt-0.5">{alertTxt.tap}</Text>
            </View>
          </View>
        )}

        {debitMissing && selectedCulture && (
          <View className="flex-row items-center gap-2.5 bg-amber-50 border border-amber-100 rounded-2xl px-4 py-3 mb-3">
            <View className="w-8 h-8 rounded-full bg-amber-100 items-center justify-center">
              <Ionicons name="warning-outline" size={15} color="#d97706" />
            </View>
            <View className="flex-1">
              <Text className="text-[13px] font-bold text-amber-700">{t("irrigation.flowNotConfigured")}</Text>
              <Text className="text-[11px] text-amber-500 mt-0.5">
                {translateCropName(selectedCulture.nom, language)} {t("irrigation.flowNotConfiguredDesc")}
              </Text>
            </View>
          </View>
        )}

        <WeatherAlert
          city={selectedCulture?.region || "Tunis"}
          onReductionChange={setRainReduction}
        />

        {activeTab === "status" && selectedCulture && (
          <AutoRecommendation
            besoins={besoins}
            historyItems={historyItems}
            rainReduction={rainReduction}
          />
        )}

        {/* ── Sélecteur de culture ── */}
        <TouchableOpacity
          className="flex-row items-center bg-white rounded-3xl p-4 mb-3 shadow-sm elevation-1"
          onPress={() => setCultureModalVisible(true)}
          activeOpacity={0.8}
        >
          <View className="w-12 h-12 rounded-full bg-emerald-50 items-center justify-center mr-3">
            <Text className="text-[22px]">🌿</Text>
          </View>
          <View className="flex-1">
            <Text className="text-[11px] font-semibold text-gray-400 uppercase tracking-wide mb-0.5">
              {t("irrigation.cultureLabel")}
            </Text>
            {selectedCulture ? (
              <>
                <Text className="text-[17px] font-bold text-gray-900">
                  {translateCropName(selectedCulture.nom, language)}
                </Text>
                <View className="flex-row flex-wrap items-center gap-1.5 mt-1.5">
                  <View className="bg-gray-100 rounded-full px-2 py-0.5">
                    <Text className="text-[11px] text-gray-500">{selectedCulture.parcelle}</Text>
                  </View>
                  <View className="bg-gray-100 rounded-full px-2 py-0.5">
                    <Text className="text-[11px] text-gray-500">{selectedCulture.surface} m²</Text>
                  </View>
                  {selectedCulture.nombreArbres ? (
                    <View className="bg-gray-100 rounded-full px-2 py-0.5">
                      <Text className="text-[11px] text-gray-500">{selectedCulture.nombreArbres} {plantUnit}s</Text>
                    </View>
                  ) : null}
                  {selectedCulture.region ? (
                    <View className="bg-gray-100 rounded-full px-2 py-0.5">
                      <Text className="text-[11px] text-gray-500">🌍 {selectedCulture.region}</Text>
                    </View>
                  ) : null}
                </View>
              </>
            ) : (
              <Text className="text-[16px] text-gray-400 italic font-normal">
                {cultures.length === 0 ? t("irrigation.noCulture") : t("irrigation.selectCulture")}
              </Text>
            )}
          </View>
          <Ionicons name={cultureModalVisible ? "chevron-up" : "chevron-down"} size={22} color="#9ca3af" />
        </TouchableOpacity>

        {/* ── Onglets ── */}
        <View className="flex-row bg-gray-100 rounded-2xl p-1 mb-4">
          {["status", "details", "chart", "history"].map((tab) => (
            <TouchableOpacity
              key={tab}
              className={`flex-1 py-2.5 rounded-xl items-center ${activeTab === tab ? "bg-white shadow-sm elevation-1" : ""}`}
              onPress={() => setActiveTab(tab)}
            >
              <Text
                className={`text-[12px] ${activeTab === tab ? "font-bold text-gray-900" : "font-medium text-gray-400"}`}
                numberOfLines={1}
              >
                {t(`irrigation.tab_${tab}`)}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {activeTab === "status" && (
          <>
            {/* ── Mode d'irrigation ── */}
            <View className="flex-row bg-white rounded-3xl p-2.5 mb-3 shadow-sm elevation-1 gap-1.5">
              {["goutte-à-goutte", "aspersion", "gravitaire"].map((mode) => {
                const active = selectedMode === mode;
                return (
                  <TouchableOpacity
                    key={mode}
                    className={`flex-1 items-center py-3 px-1 rounded-2xl ${active ? "bg-emerald-50" : ""}`}
                    onPress={() => handleModeChange(mode)}
                    activeOpacity={0.75}
                  >
                    <Text className="text-[22px] mb-1">{MODE_EMOJI[mode]}</Text>
                    <Text className={`text-[11px] text-center ${active ? "font-bold text-emerald-700" : "font-medium text-gray-400"}`}>
                      {getModeLabel(mode)}
                    </Text>
                    {active && (
                      <Text className="text-[10px] text-emerald-500 mt-0.5">
                        η {Math.round((1 - PERTE_PAR_MODE[mode]) * 100)}%
                      </Text>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* ── Carte statut essentielle ── */}
            {hasData && !isCompleted && (
              <View className="bg-white rounded-3xl p-5 mb-3 shadow-sm elevation-2">
                <View className="flex-row items-center gap-2 mb-4">
                  <View className={`w-9 h-9 rounded-full items-center justify-center ${statusIconBg}`}>
                    <Ionicons
                      name={besoins.isIrrigationDue ? (besoins.stockDue ? "alert" : "water") : "checkmark-circle"}
                      size={18}
                      color={statusColor}
                    />
                  </View>
                  <Text className={`text-[13px] font-bold flex-1 ${statusTextClr}`}>
                    {besoins.isIrrigationDue
                      ? (besoins.stockDue ? t("irrigation.criticalStock") : t("irrigation.toIrrigate"))
                      : t("irrigation.noIrrigationNow")}
                  </Text>
                  {loadingWeatherRegion && <ActivityIndicator size="small" color="#0369a1" />}
                </View>

                <Text className="text-[13px] text-gray-600 leading-5 mb-4">
                  {t("irrigation.cultureLabel") || "Culture"}{" "}
                  <Text className="font-bold text-gray-900">
                    {translateCropName(selectedCulture.nom, language)} ({selectedCulture.variete})
                  </Text>
                  {" · "}{getSolLabel(besoins.typeSol)}
                  {selectedCulture.region ? ` · 🌍 ${selectedCulture.region}` : ""}
                </Text>

                <View className="items-center mb-4">
                  <Text className="text-[12px] text-gray-400 mb-1">
                    {t("irrigation.volumeToApply") || "Volume à apporter"}
                  </Text>
                  <Text className="text-[52px] font-bold text-gray-900 leading-[56px]">
                    {besoins.eauM3}
                    <Text className="text-[22px] font-semibold text-gray-400"> m³</Text>
                  </Text>
                  {besoins.volumeM3Ha && (
                    <Text className="text-[13px] text-gray-400 mt-1">
                      ≈ {besoins.volumeM3Ha} m³/ha
                      {besoins.litresParArbre ? ` · ${besoins.litresParArbre} L/${plantUnit}` : ""}
                    </Text>
                  )}
                </View>

                {/* ── Instruction vanne avec date exacte ── */}
                <View className={`border p-2.5 rounded-2xl mb-4 ${
                  besoins.isIrrigationDue ? "bg-blue-50 border-blue-200" : "bg-slate-50 border-slate-200"
                }`}>
                  <View className="flex-row items-center gap-1.5 mb-1">
                    <Ionicons name="calendar" size={13} color={besoins.isIrrigationDue ? "#1d4ed8" : "#64748b"} />
                    <Text className={`text-[12px] font-bold capitalize flex-1 ${besoins.isIrrigationDue ? "text-blue-700" : "text-slate-600"}`}>
                      {fmtDateIrrig(besoins.dateProchaine, lang)}
                    </Text>
                    {besoins.isIrrigationDue ? (
                      <View className="bg-red-100 rounded-full px-2 py-0.5">
                        <Text className="text-[10px] font-bold text-red-600">{t("irrigation.toIrrigate")}</Text>
                      </View>
                    ) : (
                      <View className="bg-slate-100 rounded-full px-2 py-0.5">
                        <Text className="text-[10px] font-semibold text-slate-500">{t("irrigation.inXDays")} {besoins.joursAvantIrrig} {t("irrigation.daysShort")}</Text>
                      </View>
                    )}
                  </View>
                  <View className="flex-row items-start gap-2">
                    <Ionicons
                      name={besoins.isIrrigationDue ? "time-outline" : "checkmark-circle-outline"}
                      size={15}
                      color={besoins.isIrrigationDue ? "#2563eb" : "#16a34a"}
                      style={{ marginTop: 1 }}
                    />
                    {besoins.isIrrigationDue ? (
                      <Text className="flex-1 text-[13px] leading-5 text-blue-800">
                        {besoins.stockDue
                          ? `${t("irrigation.irrigateToday")} : `
                          : `${t("irrigation.openValve")} `}
                        <Text className="font-bold">{fmtTempsSession(besoins)}</Text>
                        {` ${t("irrigation.atFlow")} `}
                        <Text className="font-bold">{besoins.debitM3h} m³/h</Text>
                        {` (${besoins.eta}% ${t("irrigation.effShort")}), `}
                        <Text className="font-bold">{besoins.eauM3} m³</Text>
                        {` ${t("irrigation.onSurface")} `}
                        <Text className="font-bold">{besoins.surface.toLocaleString(LOCALE_MAP[lang] || "fr-FR")} m²</Text>
                      </Text>
                    ) : (
                      <Text className="flex-1 text-[13px] leading-5 text-green-700 font-semibold">
                        {t("irrigation.noIrrigationNow")} — {t("irrigation.nextIn")}{" "}
                        <Text className="font-bold">{besoins.joursAvantIrrig} {t("irrigation.daysShort")}</Text>
                      </Text>
                    )}
                  </View>
                </View>

                <TouchableOpacity
                  className="bg-emerald-600 rounded-2xl py-4 items-center"
                  onPress={handleFaitPress}
                  activeOpacity={0.85}
                >
                  <Text className="text-[16px] font-bold text-white">
                    {t("irrigation.done") || "Fait"} ✓
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  className="flex-row items-center justify-center gap-1 pt-3"
                  onPress={() => setActiveTab("details")}
                  activeOpacity={0.7}
                >
                  <Text className="text-[12px] font-semibold text-gray-400">
                    {t("irrigation.tab_details")}
                  </Text>
                  <Ionicons name="arrow-forward" size={13} color="#9ca3af" />
                </TouchableOpacity>
              </View>
            )}

            {isCompleted && selectedCulture && (() => {
              const done = completedNeeds || besoins;
              return (
                <View className="bg-white rounded-3xl p-6 mb-3 shadow-sm elevation-2 items-center">
                  <View className="w-16 h-16 rounded-full bg-emerald-50 items-center justify-center mb-2">
                    <MaterialCommunityIcons name="check-circle" size={40} color="#059669" />
                  </View>
                  <Text className="text-[16px] font-semibold text-emerald-700">
                    {t("irrigation.completed") || "Irrigation enregistrée !"}
                  </Text>
                  <Text className="text-[20px] font-bold text-gray-900 mt-1">
                    {translateCropName(selectedCulture.nom, language)}
                  </Text>
                  <Text className="text-[42px] font-bold text-gray-900 leading-[46px] mt-3">
                    {done.eauM3}{" "}<Text className="text-[20px] font-semibold text-gray-400">m³</Text>
                  </Text>
                  <Text className="text-[13px] text-gray-400 mt-1">
                    {t("irrigation.onSurface") || "sur"} {done.surface} m²
                    {done.litresParArbre ? ` · ≈ ${done.litresParArbre} L/${plantUnit}` : ""}
                  </Text>
                  <View className="flex-row items-center gap-1.5 bg-gray-50 rounded-full px-3 py-1.5 mt-3">
                    <Text className="text-[12px] text-gray-500">{done.debitM3h} m³/h · {fmtTemps(done.temps)}</Text>
                  </View>
                  <Text className="text-[12px] text-gray-400 mt-3 text-center">
                    {t("irrigation.deficitLabel")} : {done.deficitMm} mm · ETc = {done.etc} mm/j · ET₀ {done.et0} × Kc {done.kc} · η = {done.eta}%
                  </Text>
                </View>
              );
            })()}
          </>
        )}

        {activeTab === "details" && (
          <View>
            {!selectedCulture ? (
              <View className="bg-white rounded-3xl items-center py-12 shadow-sm elevation-1">
                <Text className="text-5xl mb-3">🧪</Text>
                <Text className="text-[15px] text-gray-400 italic">
                  {t("irrigation.selectCulture")}
                </Text>
              </View>
            ) : (
              <View className="bg-white rounded-3xl p-5 mb-3 shadow-sm elevation-2">
                <View className="flex-row items-center bg-slate-50 rounded-2xl p-2.5 mb-3">
                  {[
                    { label: `ET₀${besoins.sourceRegion ? ` (${selectedCulture.region})` : ""}`, val: besoins.et0, unit: "mm/j", color: "text-blue-600" },
                    { label: besoins.kcLabel || "Kc (FAO-56)", val: besoins.kc, unit: kcStade || moisActuel, color: "text-violet-600", loading: loadingKc },
                    { label: "ETc",          val: besoins.etc, unit: "mm/j", color: "text-green-600" },
                    { label: t("irrigation.rfuSoil") || "RFU sol", val: besoins.rfu, unit: "mm", color: "text-violet-600" },
                  ].map((item, i, arr) => (
                    <React.Fragment key={item.label}>
                      <View className="flex-1 items-center">
                        <Text className="text-[10px] text-gray-500 mb-1 text-center">{item.label}</Text>
                        {item.loading
                          ? <ActivityIndicator size="small" color="#7c3aed" style={{ marginVertical: 4 }} />
                          : <Text className={`text-[18px] font-bold ${item.color}`}>{item.val}</Text>
                        }
                        <Text className="text-[10px] text-gray-400 mt-0.5">{item.unit}</Text>
                      </View>
                      {i < arr.length - 1 && <View className="w-px h-9 bg-gray-200" />}
                    </React.Fragment>
                  ))}
                </View>

                <Text className="text-[11px] text-gray-400 mb-3">
                  {t("irrigation.etcTheoretical") || "ETc théorique"}: {besoins.eauTheoriqueMm} mm
                  {" · "}{t("irrigation.losses") || "pertes"}: {besoins.perteMm} mm ({besoins.pourcentagePerte}%)
                  {besoins.volumeLitres
                    ? ` · ${besoins.volumeLitres.toLocaleString("fr-FR")} L ${t("irrigation.onSurface") || "sur"} ${besoins.surface} m²`
                    : ""}
                  {besoins.debitGoutteur > 0
                    ? ` · ${besoins.debitGoutteur} L/h × ${besoins.nbGoutteursParArbre} ${t("irrigation.goutteur")}s/${plantUnit}`
                    : ""}
                  {" · "}{t("irrigation.totalFlow") || "Débit total"}: {besoins.debitM3h} m³/h ({fmtTempsSession(besoins)}, {besoins.eta}% {t("irrigation.effShort") || "eff."})
                </Text>

                <View className="flex-row items-start gap-2 bg-violet-50 border border-violet-100 px-2.5 py-2 rounded-2xl mb-3">
                  <Text className="text-[13px] mt-0.5">🧪</Text>
                  <View className="flex-1">
                    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-0.5">
                      <Text className="text-[12px] text-violet-700">
                        <Text className="font-bold">θcc = {besoins.thetaCcDisplay ?? "—"}</Text>
                        <Text className="text-violet-500"> cm³/cm³</Text>
                      </Text>
                      <Text className="text-[12px] text-violet-700">
                        <Text className="font-bold">θpf = {besoins.thetaPfDisplay ?? "—"}</Text>
                        <Text className="text-violet-500"> cm³/cm³</Text>
                      </Text>
                      <View className={`rounded-full px-2 py-0.5 ${
                        besoins.thetaSource === "saxton_rawls" ? "bg-blue-100"
                        : besoins.thetaSource === "mesure" ? "bg-green-100"
                        : "bg-violet-100"
                      }`}>
                        <Text className={`text-[10px] font-semibold ${
                          besoins.thetaSource === "saxton_rawls" ? "text-blue-700"
                          : besoins.thetaSource === "mesure" ? "text-green-700"
                          : "text-violet-500"
                        }`}>
                          {besoins.thetaSource === "saxton_rawls" ? "🔬 Saxton & Rawls"
                           : besoins.thetaSource === "mesure" ? "✓ Mesure"
                           : "FAO-56 std"}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>

                {/* ── Stock hydrique ── */}
                {(() => {
                  const isWarn = besoins.stockAlert === "warning";
                  const isCrit = besoins.stockAlert === "critical";
                  const bg     = isCrit ? "bg-red-50 border-red-200"
                               : isWarn ? "bg-orange-50 border-orange-200"
                               : "bg-emerald-50 border-emerald-100";
                  const barClr = isCrit ? "bg-red-500" : isWarn ? "bg-orange-400" : "bg-emerald-500";
                  const txtClr = isCrit ? "text-red-700" : isWarn ? "text-orange-700" : "text-emerald-700";
                  const icon   = isCrit ? "alert-circle" : isWarn ? "warning" : "water";
                  const iconClr= isCrit ? "#dc2626" : isWarn ? "#ea580c" : "#059669";
                  const pct    = Math.max(0, Math.min(100, besoins.stockPct ?? 100));
                  return (
                    <View className={`border rounded-2xl px-2.5 py-2 mb-3 ${bg}`}>
                      <View className="flex-row items-center gap-1.5 mb-1">
                        <Ionicons name={icon} size={13} color={iconClr} />
                        <Text className={`text-[11px] font-bold flex-1 ${txtClr}`}>
                          {t("irrigation.stockSoil")} : {besoins.W_current?.toFixed(1)} mm / {besoins.W_cc?.toFixed(0)} mm
                          {besoins.peff > 0 ? `  🌧 Peff=${besoins.peff?.toFixed(1)} mm` : ""}
                          {isCrit ? `  ⚠ ${t("irrigation.criticalStock")}`
                          : isWarn ? `  ⚠ ${t("irrigation.warnStock")}`
                          : `  ✓ ${t("irrigation.sufficientReserve")}`}
                        </Text>
                      </View>
                      <View className="h-2 bg-gray-200 rounded-full overflow-hidden mb-1">
                        <View className={`h-full rounded-full ${barClr}`} style={{ width: `${pct}%` }} />
                      </View>
                      <Text className="text-[10px] text-gray-500">
                        W_cc = {besoins.W_cc?.toFixed(0)} mm · seuil RFU = {besoins.W_seuil?.toFixed(0)} mm · W_pf = {besoins.W_pf_mm?.toFixed(0)} mm · stock = {besoins.W_current?.toFixed(1)} mm ({pct}% RU){besoins.rainRaw > 0 ? `  · 🌧 pluie = ${besoins.rainRaw?.toFixed(1)} mm → Peff = ${besoins.peff?.toFixed(1)} mm` : ""}
                      </Text>
                    </View>
                  );
                })()}

                {/* ── Programme FAO-56 ── */}
                <View className="flex-row items-start gap-2 bg-violet-50 border border-violet-100 p-2.5 rounded-2xl">
                  <Ionicons name="calendar-outline" size={15} color="#7c3aed" />
                  <Text className="flex-1 text-[13px] leading-5 text-violet-700">
                    RU = {besoins.ru} mm · RFU = {besoins.rfu} mm (p={besoins.pAdj}, z={besoins.z} m) · {t("irrigation.deficitLabel")} = {besoins.deficitMm} mm{besoins.deficitTotalM3 ? ` (${besoins.deficitTotalM3} m³)` : ""}.{" "}
                    <Text className="font-bold">
                      {t("irrigation.frequency")} : {t("irrigation.everyDays")} {besoins.frequenceJours} {t("irrigation.daysShort")}
                    </Text>
                    {` · ${t("irrigation.next")} : `}
                    <Text className="font-bold">{fmtDateIrrig(besoins.dateProchaine, lang)}</Text>
                    {besoins.joursAvantIrrig > 0 ? ` (J+${besoins.joursAvantIrrig}).` : ` (${t("common.today").toLowerCase()}).`}
                  </Text>
                </View>
              </View>
            )}
          </View>
        )}

        {activeTab === "chart" && (
          <View>
            {!selectedCulture ? (
              <View className="bg-white rounded-3xl items-center py-12 shadow-sm elevation-1">
                <Text className="text-5xl mb-3">📈</Text>
                <Text className="text-[15px] text-gray-400 italic">
                  {t("irrigation.selectCulture")}
                </Text>
              </View>
            ) : (
              <>
                <View className="bg-white rounded-3xl p-4 mb-3 shadow-sm elevation-1">
                  <DepletionCurveChart
                    besoins={besoins}
                    historyItems={historyItems}
                    selectedCulture={selectedCulture}
                  />
                </View>
                <View className="bg-white rounded-3xl p-4 mb-3 shadow-sm elevation-1">
                  <ETcHistory
                    key={etcHistoryKey}
                    cultureId={selectedCulture._id}
                    cultureName={selectedCulture.nom}
                    todayEtc={parseFloat(besoins.etc)}
                    todayEt0={parseFloat(besoins.et0)}
                    todayKc={parseFloat(besoins.kc)}
                  />
                </View>
              </>
            )}
          </View>
        )}

        {activeTab === "history" && (
          <View className="mb-3">
            {historyItems.length === 0 ? (
              <View className="bg-white rounded-3xl items-center py-12 shadow-sm elevation-1">
                <Text className="text-5xl mb-3">📋</Text>
                <Text className="text-[15px] text-gray-400 italic">
                  {t("irrigation.noHistory") || "Aucune irrigation enregistrée"}
                </Text>
              </View>
            ) : (
              historyItems.map((item) => {
                const surface     = item.surface || selectedCulture?.surface || 100;
                const eauM3Val    = item.volume != null
                  ? (item.volume / 1000).toFixed(2)
                  : item.eauMm != null
                    ? ((Number(item.eauMm) * surface) / 1000).toFixed(2)
                    : "0.00";
                const debitLhVal  = item.debit || (item.debitMmh ? item.debitMmh * surface : 1000);
                const debitM3hVal = (debitLhVal / 1000).toFixed(3);
                return (
                  <View key={item._id} className="bg-white rounded-3xl p-4 mb-2.5 shadow-sm elevation-1">
                    <View className="flex-row justify-between items-center mb-2">
                      <Text className="text-[14px] font-bold text-gray-900">
                        {translateCropName(item.nom || item.cultureId?.nom, language)}
                      </Text>
                      <Text className="text-[12px] text-gray-400">{fmtDate(item.date, t, lang)}</Text>
                    </View>
                    <View className="bg-gray-100 px-2.5 py-1 rounded-full self-start mb-2">
                      <Text className="text-[11px] text-gray-500">{MODE_EMOJI[item.mode]} {getModeLabel(item.mode)}</Text>
                    </View>
                    <View className="flex-row items-center flex-wrap gap-x-2 gap-y-1">
                      <Text className="text-[20px] font-bold text-emerald-600">{eauM3Val} m³</Text>
                      <Text className="text-[13px] text-gray-300">·</Text>
                      <Text className="text-[13px] text-gray-500">{debitM3hVal} m³/h</Text>
                      <Text className="text-[13px] text-gray-300">·</Text>
                      <Text className="text-[13px] text-gray-500">{item.duree || item.temps} min</Text>
                    </View>
                    {item.et0 != null && item.etc != null && (
                      <View className="flex-row mt-2 gap-3 flex-wrap">
                        <Text className="text-[11px] text-gray-400">ET₀: {Number(item.et0).toFixed(2)} mm/j</Text>
                        <Text className="text-[11px] text-emerald-500">ETc: {Number(item.etc).toFixed(2)} mm/j</Text>
                        <Text className="text-[11px] text-violet-500">Kc: {Number(item.kc).toFixed(2)}</Text>
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </View>
        )}
      </ScrollView>

      <Modal
        visible={cultureModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCultureModalVisible(false)}
      >
        <TouchableOpacity
          className="flex-1 bg-black/40"
          activeOpacity={1}
          onPress={() => setCultureModalVisible(false)}
        >
          <SafeAreaView
            edges={["bottom", "left", "right"]}
            className="absolute bottom-0 left-0 right-0 bg-white rounded-t-3xl"
          >
            <View className="items-center pb-1 pt-2.5">
              <View className="h-1 w-9 rounded-full bg-gray-200" />
            </View>
            <View className="flex-row justify-between items-center px-5 py-4 border-b border-gray-100">
              <Text className="text-[17px] font-bold text-gray-900">
                {t("irrigation.chooseCrop") || "Choisir une culture"}
              </Text>
              <TouchableOpacity onPress={() => setCultureModalVisible(false)}>
                <Ionicons name="close" size={24} color="#6b7280" />
              </TouchableOpacity>
            </View>

            {cultures.length === 0 ? (
              <View className="items-center py-10">
                <Text className="text-[40px] mb-2">🌱</Text>
                <Text className="text-[15px] text-gray-400 italic">
                  {t("irrigation.noCulture") || "Aucune culture disponible"}
                </Text>
              </View>
            ) : (
              <FlatList
                data={cultures}
                keyExtractor={(item) => item._id}
                style={{ maxHeight: 380 }}
                contentContainerStyle={{ paddingVertical: 8 }}
                renderItem={({ item }) => {
                  const isSelected = selectedCulture?._id === item._id;
                  const kcAffichéModal = isSelected
                    ? (kcDynamique?.toFixed(2) ?? parseFloat(item.kcActuel || 0.65).toFixed(2))
                    : parseFloat(item.kcActuel || 0.65).toFixed(2);
                  const itemDebitMissing = !parseFloat(item.irrigation?.debit);
                  return (
                    <TouchableOpacity
                      className={`flex-row items-center mx-4 my-1 p-4 rounded-2xl border ${
                        isSelected ? "bg-emerald-50 border-emerald-200" : "bg-gray-50 border-gray-100"
                      }`}
                      onPress={() => handleSelectCulture(item)}
                      activeOpacity={0.8}
                    >
                      <View className="flex-1">
                        <Text className={`text-[15px] font-semibold ${isSelected ? "text-emerald-700" : "text-gray-900"}`}>
                          {translateCropName(item.nom, language)}
                        </Text>
                        <Text className="text-[13px] text-gray-500 mt-0.5">{item.parcelle} · {item.variete}</Text>
                        <View className="flex-row flex-wrap mt-1.5 gap-1.5">
                          <View className="bg-white border border-gray-200 rounded-full px-2 py-0.5">
                            <Text className="text-[11px] text-gray-600">{item.surface} m²</Text>
                          </View>
                          {item.nombreArbres && (
                            <View className="bg-white border border-gray-200 rounded-full px-2 py-0.5">
                              <Text className="text-[11px] text-gray-600">
                                {item.nombreArbres} {getPlantUnit(item.nom)}s
                              </Text>
                            </View>
                          )}
                          <View className="bg-white border border-gray-200 rounded-full px-2 py-0.5">
                            <Text className="text-[11px] font-semibold text-violet-600">
                              Kc: {kcAffichéModal}{isSelected && kcStade ? ` · ${kcStade}` : ""}
                            </Text>
                          </View>
                          {itemDebitMissing && (
                            <View className="bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
                              <Text className="text-[11px] font-semibold text-amber-600">
                                ⚠ {t("irrigation.flowMissing") || "Débit non défini"}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>
                      {isSelected && <Ionicons name="checkmark-circle" size={24} color="#059669" />}
                    </TouchableOpacity>
                  );
                }}
              />
            )}
            <View className="h-6" />
          </SafeAreaView>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}
