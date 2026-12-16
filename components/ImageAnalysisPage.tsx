import React, { useState, useEffect } from 'react';
import { Header } from './Header';
import { ImageUploader } from './ImageUploader';
import { AnalysisReport } from './AnalysisReport';
import { ReportSkeleton } from './ReportSkeleton';
import { analyzeImage } from '../services/aiService';
import { generateMultiScaleCrops, runVisionScan, MODEL_ACCURACY } from '../services/tensorModelService';
import type { ScanConfig, ScanResult } from '../services/tensorModelService';
import type { AnalysisResult, ActivityLogItem, Page } from '../types';
import {
  HeartPulseIcon,
  ScanIcon,
  CloseIcon,
  ShieldCheckIcon,
  CheckCircleIcon,
  HazardIcon,
  CpuChipIcon,
  ChartBarIcon,
  ArrowPathIcon
} from './icons';
import { BackButton } from './BackButton';
import { useI18n } from './I18n';
import { exportAuditReportToPrint } from '../services/pdfExportService';
import { localDb, ownerKey } from '../services/localSqlDb';
import { SafetyDisclaimerBanner } from './SafetyDisclaimerBanner';

interface ImageAnalysisPageProps {
  onBack: () => void;
  onScheduleCheckup: () => void;
  onAnalysisComplete: (item: Omit<ActivityLogItem, 'id' | 'timestamp' | 'userPhone'>) => void;
  onNavigate?: (page: Page) => void;
}

/**
 * Strips EXIF metadata and private device GPS tags using an in-memory Canvas
 */
const fileToBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve((e.target?.result as string).split(',')[1]);
          return;
        }
        ctx.drawImage(img, 0, 0);
        // Canvas export creates a clean JPEG stream free of EXIF / GPS / device serial tags
        const cleanDataUrl = canvas.toDataURL('image/jpeg', 0.88);
        resolve(cleanDataUrl.split(',')[1]);
      };
      img.onerror = () => reject(new Error('Image decode error'));
      img.src = e.target?.result as string;
    };
    reader.onerror = (error) => reject(error);
    reader.readAsDataURL(file);
  });
};


export const ImageAnalysisPage: React.FC<ImageAnalysisPageProps> = ({
  onBack,
  onScheduleCheckup,
  onAnalysisComplete,
  onNavigate
}) => {
  const { t, language } = useI18n();
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [consensusResult, setConsensusResult] = useState<ScanResult | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [ticketCreated, setTicketCreated] = useState<boolean>(false);
  const [ticketId, setTicketId] = useState<string | null>(null);

  const [config, setConfig] = useState<ScanConfig>({
    selectedModel: 'ensemble',
    sensitivityThreshold: 0.60,
    qualityGateEnabled: true
  });

  // Active Scale Viewport State
  const [activeScaleTab, setActiveScaleTab] = useState<'1.0x' | '2.0x' | '4.0x' | 'pyramid'>('pyramid');
  const [scaleCrops, setScaleCrops] = useState<{ macro: string; roi: string; micro: string } | null>(null);
  const [activeModelTab, setActiveModelTab] = useState<'consensus' | 'models' | 'remediation'>('consensus');

  const handleImageSelected = async (file: File) => {
    setImageFile(file);
    const preview = URL.createObjectURL(file);
    setImagePreview(preview);
    setAnalysis(null);
    setConsensusResult(null);
    setError(null);
    setTicketCreated(false);

    try {
      const base64 = await fileToBase64(file);
      const crops = await generateMultiScaleCrops(base64);
      setScaleCrops(crops);
    } catch (e) {
      console.warn('Error generating scale crops:', e);
    }
  };

  const handleAnalyze = async () => {
    if (!imageFile) return;
    setIsLoading(true);
    setError(null);

    try {
      const imageData = await fileToBase64(imageFile);

      const scan = await runVisionScan(imageData, config);
      const report = await analyzeImage(imageData, scan.finding);
      if (config.qualityGateEnabled && report.imageQuality?.isLowQuality) {
        setError(`${report.imageQuality.suggestion} You can turn off this check in Advanced Scan Settings.`);
        return;
      }
      setAnalysis(report);
      setConsensusResult(scan);

      onAnalysisComplete({
        type: 'image-analysis',
        title: `Photo scan: ${scan.consensusLabel}`,
        data: report,
        language
      });
    } catch (err) {
      console.error('Photo scan failed:', err);
      setError('The scan could not run, so there is no result. The image models may not have loaded: check your connection and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const clearImage = () => {
    setImageFile(null);
    setImagePreview(null);
    setScaleCrops(null);
    setAnalysis(null);
    setConsensusResult(null);
    setError(null);
    setTicketCreated(false);
  };

  const handleCreateMunicipalTicket = () => {
    const generatedTicketId = `GEO-INC-${Math.floor(100000 + Math.random() * 900000)}`;
    const ticketData = {
      ticket_id: generatedTicketId,
      created_at: new Date().toISOString(),
      user_phone: ownerKey(localDb.getSession() || { phone: '' }),
      hazard_type: consensusResult?.finding?.label || 'Not identified by the scan',
      severity: (consensusResult?.consensusSeverity === 'Critical' ? 'Priority 1 (High Vector Risk)' : 'Priority 2 (Moderate Risk)') as any,
      status: 'Open' as const,
      assigned_team: 'Not assigned',
      coordinates: 'Not recorded',
      summary: consensusResult?.recommendedAction || ''
    };

    localDb.createTicket(ticketData);

    setTicketId(generatedTicketId);
    setTicketCreated(true);
  };

  const getActiveViewportImage = () => {
    if (!scaleCrops) return imagePreview;
    if (activeScaleTab === '1.0x') return scaleCrops.macro;
    if (activeScaleTab === '2.0x') return scaleCrops.roi;
    if (activeScaleTab === '4.0x') return scaleCrops.micro;
    return imagePreview;
  };

  return (
    <div className="w-full min-h-screen p-4 sm:p-6 lg:p-8 flex flex-col bg-slate-50/50 animate-fade-in">
      <div className="w-full max-w-7xl mx-auto self-start mb-6">
        <BackButton onClick={onBack}>{t('back')}</BackButton>
      </div>

      <Header />

      <div className="w-full max-w-7xl mx-auto mt-4">
        <SafetyDisclaimerBanner featureName="Visual Hazard & Skin Inspection" />
      </div>

      {/* Main Grid */}
      <main className="w-full max-w-7xl mx-auto mt-6 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Image Viewport + Tunable Parameters (5 Cols) */}
        <div className="lg:col-span-6 space-y-5 animate-fade-in-up">
          {/* Viewport Box */}
          <div className="bg-white p-5 rounded-3xl shadow-sm border border-slate-200/80">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
                  <ScanIcon className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-800">
                    Photo Scanner
                  </h2>
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className="text-xs text-slate-400">
                      Runs in your browser. Photos are not uploaded.
                    </p>
                  </div>
                </div>
              </div>

            </div>

            {/* Spatial Scale Mode Toggle */}
            <div className="flex items-center gap-1.5 p-1 bg-slate-100/80 rounded-xl mb-3">
              <button
                type="button"
                onClick={() => setActiveScaleTab('pyramid')}
                className={`flex-1 text-xs font-semibold py-1.5 rounded-lg transition-all ${
                  activeScaleTab === 'pyramid'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Full Area
              </button>
              <button
                type="button"
                onClick={() => setActiveScaleTab('1.0x')}
                className={`flex-1 text-xs font-semibold py-1.5 rounded-lg transition-all ${
                  activeScaleTab === '1.0x'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Normal (1x)
              </button>
              <button
                type="button"
                onClick={() => setActiveScaleTab('2.0x')}
                className={`flex-1 text-xs font-semibold py-1.5 rounded-lg transition-all ${
                  activeScaleTab === '2.0x'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Close-up (2x)
              </button>
              <button
                type="button"
                onClick={() => setActiveScaleTab('4.0x')}
                className={`flex-1 text-xs font-semibold py-1.5 rounded-lg transition-all ${
                  activeScaleTab === '4.0x'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                Zoom (4x)
              </button>
            </div>

            {/* Image Canvas / Viewport */}
            <div className="aspect-video relative bg-slate-950 rounded-2xl overflow-hidden border border-slate-800/40">
              {imagePreview ? (
                <div className="w-full h-full relative group">
                  <img
                    src={getActiveViewportImage() || imagePreview}
                    alt="Selected preview"
                    className="w-full h-full object-contain transition-transform duration-300"
                  />

                  {!isLoading && (
                    <button
                      type="button"
                      onClick={clearImage}
                      className="absolute top-3 right-3 bg-black/70 hover:bg-black/90 text-white rounded-full p-1.5 transition-colors shadow-lg"
                      title="Clear image"
                      aria-label="Clear image"
                    >
                      <CloseIcon className="w-4 h-4" />
                    </button>
                  )}

                  {/* Scale Overlay Watermark */}
                  <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 bg-slate-900/80 backdrop-blur-md rounded-lg text-[10px] font-mono text-slate-300 border border-slate-700">
                    View: {activeScaleTab === 'pyramid' ? 'full photo' : activeScaleTab} • the models always scan the full photo
                  </div>
                </div>
              ) : (
                <ImageUploader onFileSelect={handleImageSelected} disabled={isLoading} />
              )}
            </div>

            {/* Pre-scan Image Quality & Illumination Inspection Alert */}
            {analysis?.imageQuality && (
              <div className={`mt-2.5 p-3 rounded-2xl border text-xs flex items-center justify-between ${
                analysis.imageQuality.isLowQuality
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
              }`}>
                <div className="flex items-center gap-2">
                  <span className="text-sm">{analysis.imageQuality.isLowQuality ? '⚠️' : '📸'}</span>
                  <div>
                    <span className="font-bold block text-[11px]">
                      {analysis.imageQuality.isLowQuality ? 'Photo quality problem' : 'Brightness and contrast are fine'}
                    </span>
                    <span className="text-[10px] opacity-90">{analysis.imageQuality.suggestion}</span>
                  </div>
                </div>
                <div className="text-right text-[10px] font-mono opacity-80">
                  Luma: {analysis.imageQuality.brightness}/255<br />
                  Contrast: {analysis.imageQuality.contrast}/100
                </div>
              </div>
            )}

            {/* Run Button */}
            <button
              type="button"
              onClick={handleAnalyze}
              disabled={!imageFile || isLoading}
              className="w-full mt-4 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 hover:from-blue-700 hover:to-indigo-800 disabled:from-slate-200 disabled:to-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed text-white font-semibold py-3 px-4 rounded-2xl flex items-center justify-center transition-all duration-200 shadow-md shadow-blue-500/20"
            >
              <CpuChipIcon className={`w-5 h-5 mr-2 ${isLoading ? 'animate-spin' : ''}`} />
              {isLoading ? 'Scanning photo...' : 'Scan This Photo'}
            </button>
            {error && (
              <p role="alert" className="mt-3 p-3 rounded-2xl border border-amber-300 bg-amber-50 text-xs text-amber-900">{error}</p>
            )}
          </div>

          {/* Advanced Scan Settings (Optional Collapsible) */}
          <details className="group bg-white rounded-3xl shadow-sm border border-slate-200/80 overflow-hidden transition-all">
            <summary className="p-5 flex items-center justify-between cursor-pointer list-none select-none hover:bg-slate-50/50">
              <div className="flex items-center gap-2">
                <CpuChipIcon className="w-4 h-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-800">
                  Advanced Scan Settings (Optional)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-indigo-600 bg-indigo-50 px-2.5 py-0.5 rounded-full">
                  Customize
                </span>
                <span className="text-slate-400 group-open:rotate-180 transition-transform text-xs">▼</span>
              </div>
            </summary>

            <div className="p-5 pt-0 border-t border-slate-100 space-y-4 mt-2">
              {/* 1. Target Vision Model Suite */}
              <div className="space-y-1.5">
                <label htmlFor="scan-model" className="text-xs font-semibold text-slate-700 flex justify-between">
                  <span>AI Detection Model</span>
                  <span className="text-slate-400 font-normal">Select engine</span>
                </label>
                <select
                  id="scan-model"
                  value={config.selectedModel}
                  onChange={(e) =>
                    setConfig({ ...config, selectedModel: e.target.value as any })
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ensemble">✨ Both models (strongest match wins)</option>
                  <option value="envnet">🌊 Environment hazards</option>
                  <option value="dermavector">🔬 Skin conditions</option>
                </select>
              </div>

              {/* 2. Sensitivity Slider */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-semibold text-slate-700">
                  <span>Minimum Match Score</span>
                  <span className="text-blue-600 font-mono">{(config.sensitivityThreshold * 100).toFixed(0)}%</span>
                </div>
                <input
                  type="range"
                  aria-label="Minimum match score"
                  min="0.30"
                  max="0.95"
                  step="0.05"
                  value={config.sensitivityThreshold}
                  onChange={(e) =>
                    setConfig({ ...config, sensitivityThreshold: parseFloat(e.target.value) })
                  }
                  className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                />
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span>Broader Scan (30%)</span>
                  <span>Balanced (60%)</span>
                  <span>Strict (95%)</span>
                </div>
              </div>

              {/* 3. Safety & Focus Toggles */}
              <div className="pt-1">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 p-2.5 bg-slate-50 rounded-xl border border-slate-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.qualityGateEnabled}
                    onChange={(e) =>
                      setConfig({ ...config, qualityGateEnabled: e.target.checked })
                    }
                    className="rounded text-blue-600 focus:ring-blue-500"
                  />
                  <span>Reject photos that are too dark, too bright or flat</span>
                </label>
              </div>
            </div>
          </details>
        </div>

        {/* Right Column: Multi-Model Consensus Report & Work Orders (7 Cols) */}
        <div className="lg:col-span-6 space-y-5 animate-fade-in-up" style={{ animationDelay: '100ms' }}>
          {isLoading ? (
            <ReportSkeleton />
          ) : consensusResult ? (
            <div className="space-y-4">
              {/* Multi-Model Navigation Tabs */}
              <div className="flex gap-2 p-1 bg-white border border-slate-200/80 rounded-2xl shadow-sm">
                <button
                  type="button"
                  onClick={() => setActiveModelTab('consensus')}
                  className={`flex-1 text-xs font-bold py-2 rounded-xl transition-all ${
                    activeModelTab === 'consensus'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  🎯 Summary
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModelTab('models')}
                  className={`flex-1 text-xs font-bold py-2 rounded-xl transition-all ${
                    activeModelTab === 'models'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  📊 Details
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModelTab('remediation')}
                  className={`flex-1 text-xs font-bold py-2 rounded-xl transition-all ${
                    activeModelTab === 'remediation'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ⚡ What to Do
                </button>
              </div>

              {/* Tab 1: Consensus Verdict */}
              {activeModelTab === 'consensus' && (
                <div className="bg-white rounded-3xl shadow-sm border border-slate-200/80 p-6 space-y-5">
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                        Scan Summary
                      </span>
                      <h3 className="text-xl font-black text-slate-900 mt-1">
                        {consensusResult.consensusLabel}
                      </h3>
                      <p className="text-xs text-slate-500 mt-1">
                        {consensusResult.recommendedAction}
                      </p>
                    </div>

                    <div className="text-right">
                      <span
                        className={`text-xs font-extrabold px-3 py-1 rounded-full ${
                          consensusResult.consensusSeverity === 'Critical'
                            ? 'bg-red-100 text-red-700'
                            : consensusResult.consensusSeverity === 'High'
                            ? 'bg-amber-100 text-amber-700'
                            : consensusResult.consensusSeverity === 'Low'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {consensusResult.finding?.isClinical ? 'See a doctor' : `${consensusResult.consensusSeverity} Risk`}
                      </span>
                      {consensusResult.finding && (
                        <div className="text-lg font-extrabold text-blue-600 mt-1 font-mono" title="Model score, not the chance of being right">
                          {(consensusResult.finding.confidence * 100).toFixed(1)}%
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Detected Items */}
                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <span className="text-xs font-bold text-slate-700">
                      Top guesses of each model, including weak ones
                    </span>
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {consensusResult.predictions.map((pred, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-100 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-blue-600" />
                            <div>
                              <span className="font-bold text-slate-800">{pred.label}</span>
                              <div className="text-[10px] text-slate-400">
                                {pred.modelSource}
                              </div>
                            </div>
                          </div>
                          <span className="font-mono font-bold text-blue-600">
                            {(pred.confidence * 100).toFixed(1)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Written report */}
                  {analysis && (
                    <div className="pt-3 border-t border-slate-100">
                      <AnalysisReport result={analysis} imageUrl={imagePreview} />
                    </div>
                  )}
                </div>
              )}

              {/* Tab 2: Individual Model Scorecards */}
              {activeModelTab === 'models' && (
                <div className="bg-white rounded-3xl shadow-sm border border-slate-200/80 p-6 space-y-4">
                  <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                    <ChartBarIcon className="w-4 h-4 text-blue-600" />
                    Measured Model Accuracy
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100 space-y-1">
                      <span className="text-[11px] font-bold text-slate-400 uppercase">
                        Water & Sanitation Model
                      </span>
                      <div className="text-xl font-extrabold text-blue-600 font-mono">
                        {MODEL_ACCURACY.envnet.toFixed(1)}%
                      </div>
                      <p className="text-[10px] text-slate-500">
                        Share of validation photos this 65-class model named correctly during training. It was trained for only 5 epochs.
                      </p>
                    </div>

                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100 space-y-1">
                      <span className="text-[11px] font-bold text-slate-400 uppercase">
                        Skin & Health Model
                      </span>
                      <div className="text-xl font-extrabold text-indigo-600 font-mono">
                        {MODEL_ACCURACY.dermavector.toFixed(1)}%
                      </div>
                      <p className="text-[10px] text-slate-500">
                        Share of evaluation photos this 200-class model named correctly. The right answer was in its top five for 30.5%.
                      </p>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">
                    Both models are experimental and are wrong most of the time. Do not use them to decide that something is safe.
                  </p>
                </div>
              )}

              {/* Tab 3: Action Checklist */}
              {activeModelTab === 'remediation' && (
                <div className="bg-white rounded-3xl shadow-sm border border-slate-200/80 p-6 space-y-4">
                  <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                    <ShieldCheckIcon className="w-4 h-4 text-emerald-600" />
                    Recommended Action Checklist
                  </h3>

                  <div className="space-y-2.5">
                    {consensusResult.actionChecklist.map((item, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-3 p-3 bg-emerald-50/60 rounded-xl border border-emerald-100 text-xs text-slate-700"
                      >
                        <CheckCircleIcon className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                        <span className="font-medium">{item}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Municipal Work Order & PDF Card */}
              <div className="bg-white p-5 rounded-3xl border border-slate-200/80 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                      <ShieldCheckIcon className="w-4 h-4 text-blue-600" />
                      Keep a Record of This Issue
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Saves the issue on this device. GeoSick does not send it to anyone: use the PDF to report it yourself.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        exportAuditReportToPrint({
                          ticketId: ticketId || undefined,
                          analysis: analysis,
                          imageUrl: imagePreview,
                          timestamp: new Date().toLocaleString()
                        })
                      }
                      className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold px-3 py-2 rounded-xl transition-all border border-slate-200 shadow-sm flex items-center gap-1.5"
                    >
                      📄 Export PDF
                    </button>

                    {ticketCreated ? (
                      <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 bg-emerald-50 px-3 py-1.5 rounded-xl border border-emerald-200">
                          <CheckCircleIcon className="w-4 h-4" />
                          <span>#{ticketId}</span>
                        </div>
                        {onNavigate && (
                          <button
                            type="button"
                            onClick={() => onNavigate('municipal-tickets')}
                            className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-3 py-1.5 rounded-xl transition-all shadow-sm flex items-center gap-1"
                          >
                            View Issues
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCreateMunicipalTicket}
                        className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-4 py-2 rounded-xl transition-all shadow-sm flex items-center gap-1.5"
                      >
                        <HazardIcon className="w-4 h-4" />
                        Save Issue
                      </button>
                    )}
                  </div>
                </div>

              </div>

            </div>
          ) : (
            <div className="bg-white p-10 rounded-3xl border border-slate-200/80 text-center text-slate-400 space-y-3">
              <ScanIcon className="w-12 h-12 mx-auto text-slate-300" />
              <h3 className="font-bold text-slate-700">No Photo Scanned Yet</h3>
              <p className="text-xs max-w-sm mx-auto">
                Upload or take a photo of a skin rash or an environmental hazard. The scan runs in your browser. It is experimental and is often wrong.
              </p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
