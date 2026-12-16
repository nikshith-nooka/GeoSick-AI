import type {
    AnalysisResult,
    LocationAnalysisResult,
    Facility,
    PrescriptionAnalysisResult,
    HealthForecast,
    MentalHealthResult,
    SymptomAnalysisResult,
    Page,
    BotCommandResponse,
    Alert,
    AlertSource,
    CityHealthSnapshot,
    AlertCategory
} from '../types';
import * as cache from './cacheService';
import {
    safeString,
    geocodeLocationOffline,
    analyzeImageOffline,
    analyzePrescriptionOffline,
    analyzeSymptomsOffline,
    analyzeMentalHealthOffline,
    chatWithBotOffline,
    getBotCommandOffline,
    getHealthForecastOffline,
    getLiveHealthAlertsOffline,
    getLocalHealthAlertsOffline,
    getCityHealthSnapshotOffline
} from './offlineAiEngine';
import { resolveRealisticLocationName } from './geoResolverService';

export { safeString };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * General health guidance for a map point. It depends only on distance from the equator:
 * no live or local measurement is used.
 */
export const analyzeLocationByCoordinates = async (
    lat: number,
    lng: number,
    language: string = 'en',
    knownLocationName?: string
): Promise<{ analysis: LocationAnalysisResult; imageUrl: string | null }> => {
    const locationName = safeString(knownLocationName || await resolveRealisticLocationName(lat, lng), `Location (${lat.toFixed(2)}, ${lng.toFixed(2)})`);
    const isTropical = Math.abs(lat) < 25;

    const analysis: LocationAnalysisResult = {
        locationName,
        hazards: [
            isTropical
                ? { hazard: "Mosquito-borne illness", description: "Warm, wet weather in the tropics helps mosquitoes breed in standing water." }
                : { hazard: "Seasonal air quality and cold weather", description: "Outside the tropics, winter often brings more respiratory viruses and, in cities, more particle pollution." }
        ],
        diseases: [
            isTropical
                ? {
                    name: "Dengue, malaria and other mosquito-borne fevers",
                    cause: "Bites from infected mosquitoes. Which diseases are present depends on the country and season.",
                    precautions: [
                        "Empty standing water from coolers, plant saucers and open containers.",
                        "Use repellent with DEET or picaridin, and sleep under a net.",
                        "See a doctor for any fever during or after travel."
                    ]
                }
                : {
                    name: "Flu, colds and asthma flare-ups",
                    cause: "Respiratory viruses, cold air and particle pollution.",
                    precautions: [
                        "Keep up with the vaccines your doctor recommends.",
                        "Check an official air quality source before exercising outdoors.",
                        "Carry prescribed inhalers."
                    ]
                }
        ],
        summary: `General guidance for ${isTropical ? 'tropical' : 'non-tropical'} areas, chosen from the latitude of ${locationName}. It is not based on live or local health data.`
    };

    return { analysis, imageUrl: null };
};

/**
 * Written report for a photo scan. `finding` comes from the vision models.
 */
export const analyzeImage = async (
    base64ImageData: string,
    finding?: { label: string; isClinical: boolean; confidence: number }
): Promise<AnalysisResult> => analyzeImageOffline(base64ImageData, 'image/jpeg', null, finding);

/**
 * Hospitals, clinics and pharmacies within 6 km, from OpenStreetMap. Returns an empty list when the
 * map has none, and throws when the service cannot be reached. It never invents a facility.
 */
export const findFacilitiesByCoordinates = async (coords: { lat: number; lng: number }): Promise<Omit<Facility, 'distance'>[]> => {
    const cacheKey = `facilities_osm_v2_${coords.lat.toFixed(3)}_${coords.lng.toFixed(3)}`;
    const cached = cache.get<Omit<Facility, 'distance'>[]>(cacheKey);
    if (cached) return cached;

    const around = `(around:6000,${coords.lat},${coords.lng})`;
    const query = `[out:json][timeout:10];nwr["amenity"~"^(hospital|clinic|pharmacy)$"]["name"]${around};out center 30;`;
    const res = await fetch(`https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`OpenStreetMap search failed (HTTP ${res.status})`);
    const data = await res.json();

    const facilities = (data.elements || []).map((el: any): Omit<Facility, 'distance'> => {
        const lat = el.lat ?? el.center?.lat;
        const lng = el.lon ?? el.center?.lon;
        const type: Facility['type'] = el.tags.amenity === 'hospital' ? 'Hospital' : el.tags.amenity === 'pharmacy' ? 'Pharmacy' : 'Clinic';
        return { name: el.tags['name:en'] || el.tags.name, type, lat, lng, url: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` };
    });
    cache.set(cacheKey, facilities, 60);
    return facilities;
};

/**
 * Prescription Analysis
 */
export const analyzePrescription = async (): Promise<PrescriptionAnalysisResult> => analyzePrescriptionOffline();

/**
 * Mental Health Assistant
 */
export const analyzeMentalHealth = async (
    input: Record<string, string> | string,
    language: string = 'en'
): Promise<MentalHealthResult> => {
    await sleep(250);
    return analyzeMentalHealthOffline(input, language);
};

/**
 * Conversational Health Assistant
 */
export const chatWithBot = async (
    history: { role: 'user' | 'model'; parts: string }[],
    message: string,
    language: string = 'en'
): Promise<BotCommandResponse> => {
    await sleep(200);
    return chatWithBotOffline(history, message, language);
};

/**
 * Bot Command Parser
 */
export const getBotCommand = async (
    prompt: string,
    language: string = 'en',
    availablePages?: Page[]
): Promise<BotCommandResponse> => {
    await sleep(150);
    return getBotCommandOffline(prompt, language, availablePages);
};

/**
 * Geocoding
 */
export const geocodeLocation = async (
    query: string
): Promise<{ lat: number; lng: number; foundLocationName: string }> => {
    await sleep(150);
    return geocodeLocationOffline(query);
};

/**
 * Regional Health Forecast
 */
export const getHealthForecast = async (
    coords: { lat: number; lng: number },
    language: string = 'en'
): Promise<HealthForecast> => {
    await sleep(200);
    return getHealthForecastOffline(coords, language);
};

/**
 * Symptom Checker & Clinical Triage
 */
export const analyzeSymptoms = async (
    symptoms: string,
    language: string = 'en'
): Promise<SymptomAnalysisResult> => {
    await sleep(250);
    return analyzeSymptomsOffline(symptoms, language);
};

/**
 * General health advisories
 */
export const getLiveHealthAlerts = async (
    forceRefresh: boolean = false
): Promise<Alert[]> => {
    await sleep(150);
    return getLiveHealthAlertsOffline();
};

/**
 * General advisory for a map point
 */
export const getLocalHealthAlerts = async (
    lat: number,
    lng: number,
    forceRefresh: boolean = false
): Promise<Alert[]> => {
    await sleep(150);
    return getLocalHealthAlertsOffline(lat, lng);
};

/**
 * City Health Snapshot
 */
export const getCityHealthSnapshot = async (
    cityName: string,
    country: string,
    language: string = 'en'
): Promise<CityHealthSnapshot> => {
    await sleep(200);
    return getCityHealthSnapshotOffline(cityName, country);
};
