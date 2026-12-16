import React, { useState, useEffect, useCallback } from 'react';
import { BackButton } from './BackButton';
import { ArrowPathIcon, CheckCircleIcon, CpuChipIcon, ShieldCheckIcon } from './icons';
import { MODEL_ACCURACY } from '../services/tensorModelService';
import { getModelCacheStatus, precacheAllModels, clearAllCache, ModelCacheStatus } from '../services/offlineModelStorage';

interface FlywheelStats {
    total_ingested_interactions: number;
    current_buffer_count: number;
    total_retraining_cycles: number;
}

interface AiFlywheelDashboardProps {
    onBack: () => void;
}

export const AiFlywheelDashboard: React.FC<AiFlywheelDashboardProps> = ({ onBack }) => {
    const [flywheelStats, setFlywheelStats] = useState<FlywheelStats | null>(null);
    const [isRetraining, setIsRetraining] = useState(false);
    const [retrainSuccessMsg, setRetrainSuccessMsg] = useState<string | null>(null);

    // IndexedDB Offline Model Cache State
    const [cacheStatus, setCacheStatus] = useState<ModelCacheStatus | null>(null);
    const [isCaching, setIsCaching] = useState(false);
    const [cacheProgress, setCacheProgress] = useState<{ model: string; pct: number } | null>(null);
    const [cacheMsg, setCacheMsg] = useState<string | null>(null);

    const apiBaseUrl = (import.meta as any).env?.VITE_INFERENCE_API_URL;

    const fetchStatus = useCallback(async () => {
        if (!apiBaseUrl) return;
        try {
            const res = await fetch(`${apiBaseUrl}/api/v1/models/status`);
            setFlywheelStats(res.ok ? (await res.json()).flywheel : null);
        } catch {
            setFlywheelStats(null);
        }
    }, [apiBaseUrl]);

    const refreshCacheStatus = useCallback(async () => {
        const status = await getModelCacheStatus();
        setCacheStatus(status);
    }, []);

    useEffect(() => {
        fetchStatus();
        refreshCacheStatus();
    }, [fetchStatus, refreshCacheStatus]);

    const handlePrecacheModels = async () => {
        setIsCaching(true);
        setCacheMsg(null);
        try {
            await precacheAllModels((model, pct) => {
                setCacheProgress({ model, pct });
            });
            setCacheMsg("Both image models are saved in this browser. Photo scans now work without internet.");
            await refreshCacheStatus();
        } catch (e: any) {
            setCacheMsg(`Error caching models: ${e?.message || 'Network error'}`);
        } finally {
            setIsCaching(false);
            setCacheProgress(null);
        }
    };

    const handleClearCache = async () => {
        await clearAllCache();
        setCacheMsg("Saved models removed from this browser.");
        await refreshCacheStatus();
    };

    const handleTriggerRetrain = async () => {
        setIsRetraining(true);
        setRetrainSuccessMsg(null);
        try {
            const res = await fetch(`${apiBaseUrl}/api/v1/flywheel/retrain`, { method: 'POST' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            setRetrainSuccessMsg("The server finished a training run of its small environment model. The models in this browser did not change.");
            await fetchStatus();
        } catch (e: any) {
            setRetrainSuccessMsg(`The training run failed: ${e?.message || 'server not reachable'}.`);
        } finally {
            setIsRetraining(false);
        }
    };

    return (
        <div className="w-full min-h-screen p-4 sm:p-6 lg:p-8 flex flex-col items-center bg-slate-50 animate-fade-in">
            <main className="w-full max-w-5xl mx-auto z-10 space-y-6">
                <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                        <BackButton onClick={onBack} />
                        <div className="flex items-center gap-3 mt-4">
                            <div className="p-3 bg-blue-600 rounded-2xl text-white shadow-lg shadow-blue-500/30">
                                <CpuChipIcon className="w-7 h-7" />
                            </div>
                            <div>
                                <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-800 tracking-tight">
                                    Image Models
                                </h1>
                                <p className="text-slate-500 text-sm">
                                    Measured accuracy, offline download and the optional training server
                                </p>
                            </div>
                        </div>
                    </div>

                    {flywheelStats && <button
                        onClick={handleTriggerRetrain}
                        disabled={isRetraining}
                        aria-busy={isRetraining}
                        className="inline-flex items-center gap-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-semibold px-5 py-2.5 rounded-2xl shadow-md transition-all disabled:opacity-50"
                    >
                        <ArrowPathIcon className={`w-5 h-5 ${isRetraining ? 'animate-spin' : ''}`} />
                        {isRetraining ? 'Training...' : 'Run Server Training'}
                    </button>}
                </header>

                {/* IndexedDB Offline Model Cache Card */}
                <section className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white p-6 rounded-3xl shadow-xl border border-indigo-500/30 space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-2xl">
                                <ShieldCheckIcon className="w-6 h-6" />
                            </div>
                            <div>
                                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                                    Models Saved in This Browser
                                </h2>
                                <p className="text-slate-400 text-xs">
                                    Saves both models (about 35 MB) so photo scans work without internet.
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={handlePrecacheModels}
                                disabled={isCaching}
                                className="inline-flex items-center gap-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold text-xs px-4 py-2.5 rounded-xl shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-50"
                            >
                                <ArrowPathIcon className={`w-4 h-4 ${isCaching ? 'animate-spin' : ''}`} />
                                {isCaching ? (cacheProgress ? `${cacheProgress.model} (${cacheProgress.pct}%)` : 'Downloading...') : 'Download for Offline Use'}
                            </button>
                            {(cacheStatus?.clinicalCached || cacheStatus?.envCached) && (
                                <button
                                    type="button"
                                    onClick={handleClearCache}
                                    className="text-xs text-slate-400 hover:text-red-400 border border-slate-700 hover:border-red-500/40 px-3 py-2.5 rounded-xl transition-all"
                                >
                                    Remove
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Cache Progress Bar */}
                    {isCaching && cacheProgress && (
                        <div className="space-y-1.5 animate-fade-in">
                            <div className="flex justify-between text-xs text-indigo-200">
                                <span>Downloading: {cacheProgress.model}</span>
                                <span>{cacheProgress.pct}%</span>
                            </div>
                            <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                                <div
                                    className="bg-gradient-to-r from-emerald-400 to-cyan-400 h-full rounded-full transition-all duration-300"
                                    style={{ width: `${cacheProgress.pct}%` }}
                                />
                            </div>
                        </div>
                    )}

                    {cacheMsg && (
                        <div className="p-3 bg-emerald-950/60 border border-emerald-500/40 rounded-xl text-emerald-300 text-xs flex items-center gap-2 animate-fade-in">
                            <CheckCircleIcon className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                            <span>{cacheMsg}</span>
                        </div>
                    )}

                    {/* Dual Model Cache Status Badges */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div className="bg-slate-800/60 border border-slate-700/60 p-4 rounded-2xl flex items-center justify-between">
                            <div>
                                <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">ClinicalNet (200 Diseases)</span>
                                <div className="text-sm font-semibold text-slate-200 mt-0.5">
                                    SD-198 + HAM10000 EfficientNet-B0
                                </div>
                                <div className="text-xs text-slate-400 mt-1">
                                    {cacheStatus?.clinicalCached
                                        ? `Cached (${(cacheStatus.clinicalSize / (1024 * 1024)).toFixed(1)} MB) • in this browser`
                                        : 'Downloads on the first scan'}
                                </div>
                            </div>
                            <span className={`text-xs font-bold px-3 py-1 rounded-full border ${
                                cacheStatus?.clinicalCached
                                    ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                                    : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                            }`}>
                                {cacheStatus?.clinicalCached ? 'Saved' : 'Not saved'}
                            </span>
                        </div>

                        <div className="bg-slate-800/60 border border-slate-700/60 p-4 rounded-2xl flex items-center justify-between">
                            <div>
                                <span className="text-[11px] uppercase tracking-wider text-slate-400 font-bold">EnvNet (65 Hazard Classes)</span>
                                <div className="text-sm font-semibold text-slate-200 mt-0.5">
                                    TrashNet + TACO + RDD2022 EfficientNet-B0
                                </div>
                                <div className="text-xs text-slate-400 mt-1">
                                    {cacheStatus?.envCached
                                        ? `Cached (${(cacheStatus.envSize / (1024 * 1024)).toFixed(1)} MB) • in this browser`
                                        : 'Downloads on the first scan'}
                                </div>
                            </div>
                            <span className={`text-xs font-bold px-3 py-1 rounded-full border ${
                                cacheStatus?.envCached
                                    ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                                    : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                            }`}>
                                {cacheStatus?.envCached ? 'Saved' : 'Not saved'}
                            </span>
                        </div>
                    </div>
                </section>

                {retrainSuccessMsg && (
                    <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-800 flex items-center gap-3 animate-fade-in">
                        <CheckCircleIcon className="w-6 h-6 text-emerald-600 flex-shrink-0" />
                        <span className="font-medium text-sm">{retrainSuccessMsg}</span>
                    </div>
                )}

                {/* Measured results, copied from the files in training_pipeline/ */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {[
                        { label: 'EnvNet accuracy', value: `${MODEL_ACCURACY.envnet.toFixed(1)}%`, note: 'Best validation top-1 over 65 classes, after 5 epochs' },
                        { label: 'ClinicalNet accuracy', value: `${MODEL_ACCURACY.dermavector.toFixed(1)}%`, note: 'Top-1 over 200 classes on 14,354 images' },
                        { label: 'ClinicalNet top five', value: '30.5%', note: 'Right class among the five best guesses' },
                        {
                            label: 'Training server',
                            value: flywheelStats ? 'Connected' : 'Not connected',
                            note: flywheelStats
                                ? `${flywheelStats.total_ingested_interactions} stored interactions, ${flywheelStats.current_buffer_count} in the buffer, ${flywheelStats.total_retraining_cycles} cycles`
                                : 'Optional. Set VITE_INFERENCE_API_URL to use it.'
                        }
                    ].map(card => (
                        <div key={card.label} className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
                            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">{card.label}</span>
                            <div className="text-xl font-bold text-slate-800 mt-1">{card.value}</div>
                            <div className="text-xs text-slate-500 mt-1">{card.note}</div>
                        </div>
                    ))}
                </div>

                <p className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-sm text-amber-900">
                    Both models are experimental and wrong most of the time. Do not use them to decide that a place or a skin change is safe.
                </p>
            </main>
        </div>
    );
};
