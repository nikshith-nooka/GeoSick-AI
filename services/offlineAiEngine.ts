import type {
    AnalysisResult,
    PrescriptionAnalysisResult,
    HealthForecast,
    MentalHealthResult,
    SymptomAnalysisResult,
    Page,
    BotCommandResponse,
    Alert,
    CityHealthSnapshot,
    DiseaseReport,
    AlertSource,
    ImageQualityReport,
    TamperProofExif,
    ClinicalCitation,
    RecommendedLabTest,
    RedFlagEmergency
} from '../types';
import { runSentimentTensorInference } from './tensorModelService';
import { findPlaceOffline, resolveRealisticLocationName } from './geoResolverService';
import { detectRedFlags, TELE_MANAS, VANDREVALA } from './redFlags';

export const MANDATORY_CLINICAL_DISCLAIMER = 
    "NOTICE: This is general guidance from fixed rules and experimental models that no clinician has reviewed. It is NOT a medical diagnosis, prescription or treatment plan. Always consult a licensed healthcare provider before taking any medical action. In an acute life-threatening emergency, call 108 immediately.";

/**
 * Clean and safe string extraction
 */
export const safeString = (val: any, fallback: string = ''): string => {
    if (typeof val === 'string') return val;
    if (val === null || val === undefined) return fallback;
    if (typeof val === 'object') {
        const keys = ['name', 'label', 'cityName', 'locationName', 'area', 'address', 'fullAddress', 'description', 'city', 'state', 'district'];
        for (const key of keys) {
            if (val[key] && typeof val[key] === 'string') return val[key];
            if (val[key] && typeof val[key] === 'object') {
                const nested = safeString(val[key]);
                if (nested) return nested;
            }
        }
        if (typeof val.lat === 'number' || typeof val.lng === 'number') return fallback;
        try {
            return JSON.stringify(val);
        } catch {
            return fallback;
        }
    }
    return String(val);
};

/**
 * Offline geocoding against the built-in place lists. Throws when the place is not known:
 * a wrong position would send people to the wrong hospitals.
 */
export async function geocodeLocationOffline(query: string): Promise<{ lat: number; lng: number; foundLocationName: string }> {
    const place = findPlaceOffline(query);
    if (!place) throw new Error(`"${query.trim()}" is not in the built-in place list.`);
    return { lat: place.lat, lng: place.lng, foundLocationName: `${place.name}, ${place.country}` };
}

/**
 * Photo quality check: brightness and contrast only, blur is not measured
 */
export async function inspectImageQuality(imageBase64: string): Promise<ImageQualityReport> {
    if (typeof document === 'undefined') {
        return { isLowQuality: false, brightness: 128, contrast: 50, issue: 'none', suggestion: "Image quality within normal bounds." };
    }

    return new Promise((resolve) => {
        try {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve({ isLowQuality: false, brightness: 128, contrast: 50, issue: 'none' });
                    return;
                }
                const sampleW = 64;
                const sampleH = 64;
                canvas.width = sampleW;
                canvas.height = sampleH;
                ctx.drawImage(img, 0, 0, sampleW, sampleH);
                const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
                const data = imgData.data;

                let sumLuma = 0;
                const lumas: number[] = [];
                for (let i = 0; i < data.length; i += 4) {
                    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
                    sumLuma += luma;
                    lumas.push(luma);
                }
                const avgBrightness = Math.round(sumLuma / lumas.length);

                let varianceSum = 0;
                for (const luma of lumas) {
                    varianceSum += Math.pow(luma - avgBrightness, 2);
                }
                const stdDev = Math.round(Math.sqrt(varianceSum / lumas.length));

                if (avgBrightness < 35) {
                    resolve({
                        isLowQuality: true,
                        brightness: avgBrightness,
                        contrast: stdDev,
                        issue: 'underexposed_dark',
                        suggestion: "The photo is too dark. Use a light or take it in daylight."
                    });
                } else if (avgBrightness > 230) {
                    resolve({
                        isLowQuality: true,
                        brightness: avgBrightness,
                        contrast: stdDev,
                        issue: 'overexposed_bright',
                        suggestion: "The photo is too bright or washed out. Turn away from direct light."
                    });
                } else if (stdDev < 14) {
                    resolve({
                        isLowQuality: true,
                        brightness: avgBrightness,
                        contrast: stdDev,
                        issue: 'low_contrast',
                        suggestion: "The photo has very little contrast. Hold the camera steady and move closer."
                    });
                } else {
                    resolve({
                        isLowQuality: false,
                        brightness: avgBrightness,
                        contrast: stdDev,
                        issue: 'none',
                        suggestion: "Brightness and contrast are fine. Blur is not checked."
                    });
                }
            };
            img.onerror = () => {
                resolve({ isLowQuality: false, brightness: 128, contrast: 50, issue: 'none' });
            };
            img.src = imageBase64;
        } catch {
            resolve({ isLowQuality: false, brightness: 128, contrast: 50, issue: 'none' });
        }
    });
}

/**
 * SHA-256 checksum of the scanned photo. The position is included only when it is known.
 */
async function computePhotoChecksum(imageBase64: string, location?: { lat: number; lng: number } | null): Promise<TamperProofExif | undefined> {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(imageBase64));
    const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
    return {
        timestamp: new Date().toISOString(),
        sha256Checksum: `SHA256:${hex}`,
        ...(location ? { latitude: location.lat, longitude: location.lng } : {})
    };
}

/**
 * Guidance text for a scan. `finding` is the class the vision models agreed on, or undefined when
 * they were not confident. The text comes from fixed templates; nothing here looks at the pixels
 * apart from the photo quality check.
 */
async function _analyzeImageOfflineInternal(
    imageBase64: string,
    mimeType: string,
    location?: { lat: number; lng: number } | null,
    finding?: { label: string; isClinical: boolean }
): Promise<AnalysisResult> {
    const desc = (finding?.label || '').toLowerCase();
    const has = (...words: string[]) => words.some(w => desc.includes(w));
    const imageFormatted = imageBase64.startsWith('data:') ? imageBase64 : `data:${mimeType || 'image/jpeg'};base64,${imageBase64}`;

    const imageQuality = await inspectImageQuality(imageFormatted);
    const tamperProof = await computePhotoChecksum(imageFormatted, location);

    if (!finding) {
        return {
            hazards: [],
            diseases: [],
            summary: "The scan could not identify anything in this photo with enough confidence. This does not mean the area or skin is safe. Check a possible hazard in person, and show any skin change that worries you to a doctor.",
            imageQuality,
            tamperProof
        };
    }

    if (finding.isClinical) {
        const isBiteOrRash = has('bite', 'dermatitis', 'eczema', 'urticaria');
        return {
            hazards: [],
            diseases: [
                {
                    name: `Possible visual match: ${finding.label}`,
                    cause: "This is a guess from an experimental image model that is wrong most of the time. It is not a diagnosis.",
                    precautions: [
                        "Show this skin change to a doctor or dermatologist.",
                        "Go soon if a spot is new, changing, bleeding or not healing.",
                        ...(isBiteOrRash ? ["Seek care promptly if you also have fever, joint pain, facial swelling or a spreading rash."] : [])
                    ]
                }
            ],
            summary: `The skin model's best match is "${finding.label}". Treat this only as a reason to ask a doctor, not as an answer.`,
            imageQuality,
            tamperProof
        };
    }

    if (has('clean', 'sanitized', 'maintained')) {
        return {
            isCleanBaseline: true,
            hazards: [],
            diseases: [],
            summary: "The model matched this photo to a clean area. It can miss hazards, so check for standing water, waste and drains in person.",
            imageQuality,
            tamperProof
        };
    }

    const isTyreOrContainer = has('tyre', 'tire', 'bottle', 'plastic', 'container');
    const isWaterTank = has('tank', 'cistern', 'reservoir');
    const isSewageOrManhole = has('manhole', 'sewer', 'sewage', 'drain', 'gutter');
    const isChemicalEffluent = has('chemical', 'industrial chemical', 'effluent', 'oil slick', 'hazardous');
    const isAlgalPond = has('algae', 'pond', 'eutrophic');
    const isPothole = has('pothole', 'puddle', 'flood', 'waterlog', 'mosquito');
    const isSolidWaste = has('trash', 'garbage', 'dump', 'waste');
    const isAirPollution = has('smoke', 'smog', 'dust', 'haze', 'exhaust', 'emission', 'burning');

    // 1. DISCARDED TYRES & ARTIFICIAL CONTAINERS (AEDES / DENGUE PRIMARY VECTOR)
    if (isTyreOrContainer) {
        return {
            hazards: [
                {
                    hazard: `Discarded Tyres & Artificial Rainwater Containers`,
                    description: "High-density micro-reservoir for Aedes aegypti and Aedes albopictus mosquito oviposition and rapid larval maturation."
                },
                {
                    hazard: "Peridomestic Arboviral Vector Reservoir",
                    description: "Proximity to human residential dwellings creates direct vector-host transmission cycles for Dengue, Chikungunya, and Zika viruses."
                }
            ],
            diseases: [
                {
                    name: "Dengue Hemorrhagic Fever & Severe Arboviral Viremia",
                    cause: "Diurnal Aedes mosquito bites following breeding in clean standing rainwater collected inside tyres and plastic discards.",
                    precautions: [
                        "Puncture, shred, or invert all discarded tyres to prevent rainwater accumulation.",
                        "Apply biological BTI (Bacillus thuringiensis israelensis) larvicidal briquettes.",
                        "Wear permethrin-treated clothing and apply DEET/Picaridin repellent during morning and dusk hours."
                    ]
                },
                {
                    name: "Chikungunya Arthritic Syndrome",
                    cause: "Transmission of Chikungunya alphavirus from peridomestic container-breeding vectors.",
                    precautions: [
                        "Conduct weekly 'Dry Day' inspections around residential compounds.",
                        "Dispose of single-use plastic cups, coconut shells, and open containers."
                    ]
                }
            ],
            summary: "The photo was matched to discarded containers or tyres. Rainwater in them is a common breeding place for Aedes mosquitoes. Empty or remove anything that holds water."
        };
    }

    // 2. UNCOVERED WATER STORAGE / OVERHEAD TANKS (ANOPHELES / MALARIA)
    if (isWaterTank) {
        return {
            hazards: [
                {
                    hazard: `Uncovered Domestic / Overhead Water Storage`,
                    description: "Exposed water surface in domestic cisterns fostering urban Anopheles stephensi malaria vector proliferation."
                },
                {
                    hazard: "Biofilm & Legionella Colonization Risk",
                    description: "Stagnant unchlorinated storage tanks subject to bacterial biofilm and thermal incubation."
                }
            ],
            diseases: [
                {
                    name: "Urban Malaria (Plasmodium vivax / falciparum)",
                    cause: "Nocturnal Anopheles vector breeding in clean overhead and underground cisterns.",
                    precautions: [
                        "Fit tanks with tight-fitting hermetic mosquito-proof nylon mesh covers.",
                        "Apply approved insect growth regulators (Temephos 50% EC) or biological guppy fish.",
                        "Sleep under insecticide-treated bed nets (ITNs)."
                    ]
                }
            ],
            summary: "Uncovered water storage detected. High correlation with urban malaria transmission vectors. Immediate tank hermetic sealing and larvicidal disinfection mandated."
        };
    }

    // 3. OVERFLOWING SEWAGE / MANHOLE EFFLUENT (ENTERIC PATHOGENS)
    if (isSewageOrManhole) {
        return {
            hazards: [
                {
                    hazard: `Overflowing Municipal Sewage & Manhole Effluent`,
                    description: "Raw human fecal coliform, pathogenic Escherichia coli, Salmonella enterica, and Vibrio cholerae surface saturation."
                },
                {
                    hazard: "Leptospiral Contamination & Bio-Aerosolization",
                    description: "Wastewater runoff carrying rodent urine and anaerobic microbial endotoxins."
                }
            ],
            diseases: [
                {
                    name: "Acute Cholera & Enteric Salmonellosis",
                    cause: "Ingestion or aerosol contact with surface sewage effluent contaminating nearby soil or groundwater lines.",
                    precautions: [
                        "Avoid wading through standing wastewater; wear waterproof rubber boots and heavy gloves.",
                        "Disinfect overflow perimeter with calcium hypochlorite (bleaching powder) at 5g/m².",
                        "Boil all municipal drinking water vigorously for at least 3 minutes before consumption."
                    ]
                },
                {
                    name: "Leptospirosis (Weil's Disease)",
                    cause: "Direct contact of abraded skin or mucous membranes with contaminated sewage water.",
                    precautions: [
                        "Wash exposed skin thoroughly with soap and clean water immediately.",
                        "Seek prophylactic oral doxycycline (200mg single dose) under medical supervision following high-risk submersion."
                    ]
                }
            ],
            summary: "Critical biological biohazard identified: Overflowing sewage and wastewater discharge. High risk of waterborne enteric outbreaks and leptospirosis. Urgent municipal mechanical clearing and chemical chlorination required."
        };
    }

    // 4. INDUSTRIAL CHEMICAL RUNOFF / EFFLUENT
    if (isChemicalEffluent) {
        return {
            hazards: [
                {
                    hazard: `Industrial Chemical Effluent & Toxic Hydrocarbon Sheen`,
                    description: "Visible chemical foam, heavy metals (Lead, Chromium), and volatile organic compounds (VOCs) leaching into drainage basins."
                }
            ],
            diseases: [
                {
                    name: "Toxic Contact Dermatitis & Chemical Pneumonitis",
                    cause: "Skin absorption or volatile inhalation of industrial surfactants, acids, and petrochemical solvents.",
                    precautions: [
                        "Maintain an exclusion boundary of at least 50 meters from the chemical drainage channel.",
                        "Do not utilize downstream well water for bathing, washing, or agricultural irrigation.",
                        "Alert State/Regional Pollution Control Board emergency hazard response."
                    ]
                }
            ],
            summary: "Industrial chemical effluent hazard detected. Non-biological chemical toxicity risk requiring regulatory containment and environmental monitoring."
        };
    }

    // 5. EUTROPHIC ALGAL BLOOM POND
    if (isAlgalPond) {
        return {
            hazards: [
                {
                    hazard: `Eutrophic Cyanobacterial Algal Bloom`,
                    description: "Dense microcystis and cyanobacterial surface scum producing hepatotoxins and neurotoxins, alongside Culex mosquito breeding."
                }
            ],
            diseases: [
                {
                    name: "Cyanobacterial Dermatitis & Culex Vector Encephalitis",
                    cause: "Direct skin contact with cyanotoxins and Culex mosquito proliferation in nutrient-rich eutrophic ponds.",
                    precautions: [
                        "Avoid recreational contact or animal drinking from the affected green water body.",
                        "Install solar surface aerators to disrupt cyanobacterial scum formation."
                    ]
                }
            ],
            summary: "Eutrophic algal pond detected with severe cyanobacterial proliferation and Culex vector breeding risk. Surface skimming and biological aeration recommended."
        };
    }

    // 6. FLOODED ROAD CAVITY / POTHOLE
    if (isPothole) {
        return {
            hazards: [
                {
                    hazard: `Flooded Road Cavity & Monsoon Pothole Waterlogging`,
                    description: "Stagnant muddy water pockets on broken asphalt facilitating micro-vector oviposition and road transit hazards."
                }
            ],
            diseases: [
                {
                    name: "Monsoon Vector Proliferation & Cutaneous Tetanus",
                    cause: "Stagnant puddle vector breeding and rusty metal/tar abrasions in contaminated rainwater.",
                    precautions: [
                        "Pump or suction standing water from road cavities.",
                        "Ensure up-to-date Tetanus toxoid vaccination in case of road scrape injuries."
                    ]
                }
            ],
            summary: "Flooded road cavity identified. Moderate vector breeding potential and traffic hazard. Drainage excavation and asphalt patch restoration recommended."
        };
    }

    // 7. SOLID WASTE TRASH DUMP
    if (isSolidWaste) {
        return {
            hazards: [
                {
                    hazard: `Unmanaged Solid Waste Heap & Debris Biohazard`,
                    description: "Decomposing organic matter and mixed debris fostering rodent vectors (Rattus norvegicus), flies, and soil pathogens."
                }
            ],
            diseases: [
                {
                    name: "Murine Typhus & Vector-Borne Enteric Dysentery",
                    cause: "Mechanical transmission of pathogens by Musca domestica (houseflies) and rodent flea vectors.",
                    precautions: [
                        "Dispatch municipal mechanical waste loader for rapid landfill transfer.",
                        "Apply rodenticide baits and surface lime powder (calcium hydroxide) disinfection."
                    ]
                }
            ],
            summary: "Unmanaged municipal solid waste accumulation detected. Vector harborage and enteric contamination risk. Immediate sanitation squad dispatch indicated."
        };
    }

    // 9. AIR POLLUTION / SMOKE / SMOG CONTEXT
    if (isAirPollution) {
        return {
            hazards: [
                {
                    hazard: `Suspended Fine Particulate Matter (PM2.5 / PM10)`,
                    description: "Atmospheric aerosol suspension capable of deep alveolar penetration and systemic oxidative stress."
                }
            ],
            diseases: [
                {
                    name: "Acute Particulate Bronchospasm & Respiratory Exacerbation",
                    cause: "Inhalation of combustion aerosol and industrial particulate triggers.",
                    precautions: [
                        "Wear certified N95 / FFP2 particulate respirators outdoors.",
                        "Operate indoor HEPA air purifiers and seal window drafts during peak smog hours."
                    ]
                }
            ],
            summary: "Atmospheric particulate hazard identified. Elevated ambient toxicant concentration poses high respiratory stress."
        };
    }

    return {
        hazards: [{ hazard: finding.label, description: "The photo was matched to this hazard type. Check it in person before acting." }],
        diseases: [],
        summary: `The photo was matched to "${finding.label}". No specific health guidance is stored for this type.`
    };
}

/**
 * Builds the written report for a scan. Confidence comes from the vision models, not from here.
 */
export async function analyzeImageOffline(
    imageBase64: string,
    mimeType: string,
    location?: { lat: number; lng: number } | null,
    finding?: { label: string; isClinical: boolean; confidence: number }
): Promise<AnalysisResult> {
    const raw = await _analyzeImageOfflineInternal(imageBase64, mimeType, location, finding);
    const needsAction = raw.hazards.some(h => /chemical|sewage|toxic|effluent/i.test(h.hazard));
    return {
        ...raw,
        confidenceScore: finding?.confidence ?? 0,
        lowConfidenceWarning: true, // neither model is accurate enough to drop the warning
        disclaimer: MANDATORY_CLINICAL_DISCLAIMER,
        urgencyLevel: needsAction ? 'Urgent' : 'Routine'
    };
}

/**
 * The app has no text recognition, so it cannot read a prescription. It returns an empty list for
 * the user to fill in, and never guesses medicines.
 */
export async function analyzePrescriptionOffline(): Promise<PrescriptionAnalysisResult> {
    return {
        summary: "GeoSick cannot read text from prescription photos yet. Type each medicine exactly as it is written, using the photo as a reference. If any word is unclear, ask your pharmacist or doctor.",
        verifiedByUser: false,
        medicines: [],
        precautions: [
            "Take medicines only as your doctor prescribed. Do not change or stop a course on your own.",
            "Tell your doctor and pharmacist about allergies, pregnancy, other illnesses and every other medicine you take.",
            "If dengue is possible, do not take aspirin, ibuprofen or other NSAIDs unless a doctor tells you to: they can increase bleeding."
        ],
        videos: [],
        disclaimer: MANDATORY_CLINICAL_DISCLAIMER
    };
}

/**
 * 100% Offline Symptom Analysis & Clinical Decision Support (CDS) Triage Engine
 */
export async function analyzeSymptomsOffline(symptoms: string, language: string = 'en'): Promise<SymptomAnalysisResult> {
    const s = symptoms.toLowerCase();
    
    const { medical, selfHarm } = detectRedFlags(symptoms);
    const redFlags = selfHarm ? [...medical, "Thoughts of suicide or self-harm"] : medical;

    const isEmergency = redFlags.length > 0;
    const hasUrgent = s.includes('high fever') || s.includes('vomiting blood') || s.includes('severe abdominal') ||
                      s.includes('stiff neck') || s.includes('confusion') || s.includes('persistent vomiting') || s.includes('retro-orbital') || s.includes('joint pain');

    const urgencyLevel: 'Emergency' | 'Urgent' | 'Routine' = isEmergency ? 'Emergency' : (hasUrgent ? 'Urgent' : 'Routine');

    let triage = "Routine: book a normal clinic visit if this does not improve. Get help sooner if it gets worse.";
    if (isEmergency) {
        triage = "EMERGENCY: get help now. Call 108 or 112 (India), or your local emergency number, or go to the nearest emergency department.";
    } else if (hasUrgent) {
        triage = "URGENT: see a doctor or urgent care within 12-24 hours.";
    }

    let redFlagEmergency: RedFlagEmergency | undefined = undefined;
    if (isEmergency) {
        redFlagEmergency = {
            isEmergency: true,
            redFlagsDetected: redFlags,
            emergencyProtocol: "These can be warning signs of an emergency. Do not wait for clinic hours. Call an ambulance or go to the nearest emergency department.",
            emergencyNumbers: [
                { label: "Emergency Ambulance Dispatch", number: "108" },
                { label: "National Unified Emergency", number: "112" },
                { label: "Maternal & Child Emergency", number: "102" },
                ...(selfHarm ? [{ label: "Tele-MANAS Mental Health", number: TELE_MANAS }] : [])
            ]
        };
    }

    const hasFever = s.includes('fever') || s.includes('chills') || s.includes('temperature') || s.includes('retro-orbital') || s.includes('body ache');
    const recommendedLabTests: RecommendedLabTest[] = hasFever ? [
        {
            testName: "Complete Blood Count (CBC) with Platelet Count & Hematocrit (HCT)",
            rationale: "Shows low platelets and blood concentration changes that doctors watch for in dengue.",
            urgency: isEmergency ? 'Stat / Immediate (< 12h)' : 'Urgent (within 24-48h)',
            fastingRequired: false
        },
        {
            testName: "Dengue NS1 Antigen (Day 1-5) & Dengue IgM/IgG ELISA (>Day 5)",
            rationale: "Helps tell dengue apart from chikungunya, malaria and leptospirosis.",
            urgency: 'Urgent (within 24-48h)',
            fastingRequired: false
        },
        {
            testName: "Peripheral Blood Smear for Malarial Parasite (MP / QBC)",
            rationale: "Looks for malaria parasites in the blood.",
            urgency: 'Urgent (within 24-48h)',
            fastingRequired: false
        }
    ] : [];

    if (s.includes('vomit') || s.includes('diarrhea') || s.includes('loose') || s.includes('dehydrat')) {
        recommendedLabTests.push({
            testName: "Serum Electrolytes (Sodium, Potassium, Chloride, Bicarbonate)",
            rationale: "Evaluates severe hypokalemia, hyponatremia, and metabolic acidosis caused by enteric fluid loss.",
            urgency: 'Stat / Immediate (< 12h)',
            fastingRequired: false
        });
    }

    const potentialConditions: SymptomAnalysisResult['potentialConditions'] = [];
    
    if (hasFever) {
        potentialConditions.push({
            name: "Vector-Borne Arboviral Febrile Syndrome (Dengue / Malaria / Chikungunya)",
            description: "High-grade acute pyrexia with retro-orbital pain, severe arthralgia, or rigors linked to seasonal mosquito vector exposure. Platelet monitoring and NS1 antigen / peripheral smear indicated."
        });
        potentialConditions.push({
            name: "Acute Viral Upper Respiratory Infection (Influenza / Parainfluenza)",
            description: "Systemic viral illness characterized by fever, non-productive cough, fatigue, and generalized myalgia."
        });
    }

    if (s.includes('cough') || s.includes('sore throat') || s.includes('throat') || s.includes('cold') || s.includes('congestion')) {
        potentialConditions.push({
            name: "Acute Pharyngitis / Viral Bronchial Irritation",
            description: "Inflammation of the upper respiratory mucosa resulting from airborne pathogens or particulate matter inhalation."
        });
    }

    if (s.includes('stomach') || s.includes('diarrhea') || s.includes('nausea') || s.includes('vomit') || s.includes('cramp') || s.includes('loose')) {
        potentialConditions.push({
            name: "Acute Enteric Gastroenteritis (Waterborne / Foodborne)",
            description: "Enteric mucosal inflammation from bacterial or viral pathogens, presenting with abdominal cramping, hyper-motility, and rapid fluid loss."
        });
    }

    if (s.includes('headache') || s.includes('migraine') || s.includes('head')) {
        potentialConditions.push({
            name: "Tension-Type Cephalea / Sinus Congestion Headache",
            description: "Frontal or temporal cranial tension exacerbated by dehydration, environmental allergen exposure, or mental strain."
        });
    }

    const unmatched = potentialConditions.length === 0 && !isEmergency && !hasUrgent;
    if (unmatched) {
        triage = "Not recognised: this checker matches a short list of English symptom words and found none. That does not mean your symptoms are minor. Please consult a doctor.";
    }

    return {
        summary: potentialConditions.length > 0
            ? `You wrote: "${symptoms}". Common causes to discuss with a doctor: ${potentialConditions.slice(0, 3).map(c => c.name.split(' (')[0]).join(', ')}. This is keyword matching, not a diagnosis.`
            : `You wrote: "${symptoms}". No cause is suggested for this description.`,
        triageRecommendation: triage,
        urgencyLevel,
        redFlagEmergency,
        recommendedLabTests,
        skinToneVarianceNotice: !/rash|skin|bite|itch|spot/.test(s) ? undefined : "Dermatological Presentation Variance (Fitzpatrick Phototypes I–VI): Cutaneous signs of vector bites and viral exanthems (e.g. Dengue rash, tick bites, scabies) present as bright erythematous pink/red macules on fair skin (Types I–III), whereas on melanin-rich skin (Types IV–VI), they frequently appear as violaceous, slate-gray, or hyperpigmented macules with minimal erythema. Clinical confirmation through systemic vitals and lab testing is required.",
        clinicalCitations: hasFever ? [
            {
                source: "World Health Organization (WHO)",
                guideline: "Handbook for Clinical Management of Dengue",
                year: "2012",
                url: "https://www.who.int/publications/i/item/9789241504713"
            }
        ] : [],
        potentialConditions: potentialConditions.slice(0, 3),
        nextSteps: isEmergency ? [
            "Call 108 or 112, or go to the nearest emergency department now.",
            "Do not wait for this app, a clinic appointment or a test result.",
            ...(selfHarm ? [`If you are thinking of harming yourself, call Tele-MANAS on ${TELE_MANAS} (24x7, free) and stay with someone you trust.`] : [])
        ] : [
            "HYDRATION & ELECTROLYTES: Sip WHO-formula Oral Rehydration Salts (ORS), coconut water, or clean boiled water continuously.",
            "VITAL SIGNS LOGGING: Record body temperature and resting pulse rate every 6 hours in a clinical log.",
            "FEVER MANAGEMENT: Use paracetamol only as directed on the pack or by a doctor; AVOID Ibuprofen/Aspirin if Dengue is prevalent.",
            "REST & ISOLATION: Sleep in a well-ventilated space under mosquito nets to prevent vector transmission to household members.",
            "CLINICAL FOLLOW-UP: Consult a primary care physician if fever persists past 48 hours or if warning signs develop."
        ],
        disclaimer: MANDATORY_CLINICAL_DISCLAIMER,
        videos: [
            {
                title: "Dengue Fever Warning Signs & When to Seek Emergency Care",
                url: "https://www.youtube.com/results?search_query=dengue+fever+warning+signs+platelet+count"
            },
            {
                title: "How to Manage High Fever & Viral Infections Safely at Home",
                url: "https://www.youtube.com/results?search_query=how+to+manage+viral+fever+at+home+safely"
            },
            {
                title: "Oral Rehydration and Fluid Management Guidelines",
                url: "https://www.youtube.com/results?search_query=hydration+and+electrolytes+recovery+health"
            }
        ]
    };
}

/**
 * In-Browser Neural Network (DistilBERT ONNX) + Clinical Mental Health Engine
 */
export async function analyzeMentalHealthOffline(input: Record<string, string> | string, language: string = 'en'): Promise<MentalHealthResult> {
    const text = typeof input === 'string' ? input.toLowerCase() : Object.values(input).join(' ').toLowerCase();
    
    // Execute real DistilBERT ONNX Neural Network Sentiment Classifier
    const tensorSentiment = await runSentimentTensorInference(text);

    const isHighAnxiety = /panic|anxious|scared|worr|overwhelmed|heart racing/.test(text);
    const isLowMood = /\bsad\b|depress|hopeless|crying|\bnumb\b|\bempty\b|lonely|no one to talk to/.test(text);
    const strainSigns = (text.match(/self-critical|remember|beat myself up|avoid thinking|exhausted|sluggish|stress or anxiety|nothing in particular|already too late|push through/g) || []).length;
    const isStrained = isHighAnxiety || isLowMood || strainSigns >= 2;

    const helplines = `Tele-MANAS: ${TELE_MANAS} | Vandrevala Foundation: ${VANDREVALA} | Emergency: 108`;

    return {
        summary: isStrained
            ? `Your answers suggest you may be carrying ${isHighAnxiety ? 'worry or anxiety' : isLowMood ? 'low mood or loneliness' : 'stress and tiredness'} right now. Noticing that is a useful first step.`
            : "Your answers do not point to strong signs of strain right now. If that does not match how you feel, trust your own sense and talk to someone.",
        potentialConcerns: isStrained ? [
            isLowMood
                ? { name: "Low mood or feeling alone", explanation: "Some answers point to low mood or little support. Talking to someone you trust, or a counsellor, can help." }
                : { name: isHighAnxiety ? "Worry and tension" : "Stress and tiredness", explanation: "Some answers point to ongoing stress. Rest, a lighter load and talking it through often help." }
        ] : [],
        copingStrategies: [
            {
                title: "Box Breathing (4-4-4-4)",
                description: "Breathe in through your nose for 4 counts, hold for 4, breathe out slowly for 4, and hold for 4. Repeat for a few minutes."
            },
            {
                title: "5-4-3-2-1 Sensory Grounding",
                description: "Name 5 things you can see, 4 you can feel, 3 you can hear, 2 you can smell, and 1 you can taste."
            },
            {
                title: "Step Back and Switch Off",
                description: "Remind yourself that a thought is not a fact. Keep the last 30 minutes before bed free of screens."
            }
        ],
        recommendation: `Talk to a friend, family member or mental health professional if these feelings last or get in the way of daily life. Free, confidential support is available 24x7 in India: ${helplines}.`,
        ...(tensorSentiment ? { confidenceScore: tensorSentiment.score, lowConfidenceWarning: tensorSentiment.score < 0.70 } : {}),
        disclaimer: "MENTAL HEALTH ADVISORY: This screening is for self-reflection and well-being literacy only. It is NOT clinical psychiatric care. If you are in severe emotional pain or having thoughts of self-harm, please reach out immediately to 24x7 crisis hotlines.",
        isEmergency: detectRedFlags(text).selfHarm,
        crisisHelpline: helplines
    };
}

/**
 * Offline Bot Command & Intent Router
 */
export async function getBotCommandOffline(
    prompt: string,
    language: string = 'en',
    availablePages?: Page[]
): Promise<BotCommandResponse> {
    const msg = prompt.toLowerCase().trim();

    // Emergencies come before any navigation or small talk
    const { medical, selfHarm } = detectRedFlags(prompt);
    if (selfHarm) {
        return {
            action: 'speak',
            responseText: `I'm really sorry you are feeling this way. You deserve support right now. Please call Tele-MANAS on ${TELE_MANAS} (free, 24x7 in India) or Vandrevala Foundation on ${VANDREVALA}. If you are in immediate danger, call 108 or 112, or your local emergency number, and stay with someone you trust.`
        };
    }
    if (medical.length > 0) {
        return {
            action: 'speak',
            responseText: `This may be an emergency (${medical.join('; ')}). Call 108 or 112 now, or your local emergency number, or go to the nearest emergency department. Do not wait for this app.`
        };
    }

    if (msg.includes('symptom') || msg.includes('check symptom') || msg.includes('triage')) {
        return { action: 'navigate', page: 'symptom-checker', responseText: "Navigating to the AI Symptom Checker & Triage tool." };
    }
    if (msg.includes('image') || msg.includes('photo') || msg.includes('scan') || msg.includes('rash') || msg.includes('picture')) {
        return { action: 'navigate', page: 'image-analysis', responseText: "Opening Environmental & Medical Image Analysis." };
    }
    if (msg.includes('prescription') || msg.includes('medicine') || msg.includes('rx') || msg.includes('pills') || msg.includes('tablet')) {
        return { action: 'navigate', page: 'prescription-analysis', responseText: "Opening Prescription & Medication Analysis." };
    }
    if (msg.includes('mental') || msg.includes('stress') || msg.includes('anxiety') || msg.includes('mood') || msg.includes('therapy')) {
        return { action: 'navigate', page: 'mental-health', responseText: "Opening the Mental Health & Emotional Well-Being portal." };
    }
    if (msg.includes('water') || msg.includes('hydrate') || msg.includes('hydration') || msg.includes('log water')) {
        return { action: 'navigate', page: 'water-log', responseText: "Taking you to your Daily Water Tracker & Hydration Log." };
    }
    if (msg.includes('alert') || msg.includes('outbreak') || msg.includes('live') || msg.includes('news')) {
        return { action: 'navigate', page: 'live-alerts', responseText: "Opening Health Advisories." };
    }
    if (msg.includes('globe') || msg.includes('map') || msg.includes('explore') || msg.includes('world') || msg.includes('earth')) {
        return { action: 'navigate', page: 'explore', responseText: "Launching the 3D Interactive Health Globe." };
    }
    if (msg.includes('forecast') || msg.includes('briefing') || msg.includes('weather') || msg.includes('aqi')) {
        return { action: 'navigate', page: 'health-briefing', responseText: "Opening general health guidance for your area." };
    }
    if (msg.includes('history') || msg.includes('past') || msg.includes('log') || msg.includes('records')) {
        return { action: 'navigate', page: 'activity-history', responseText: "Opening your Health Activity & Diagnostic History." };
    }
    if (msg.includes('profile') || msg.includes('account') || msg.includes('setting')) {
        return { action: 'navigate', page: 'profile', responseText: "Navigating to your Personal Profile & Settings." };
    }

    if (/\b(hello|hi|hey)\b/.test(msg)) {
        return {
            action: 'speak',
            responseText: "Hello! I am the GeoSick helper. I follow simple keyword rules: I can open a tool for you and answer a few basic questions about water, air and mosquitoes. In an emergency, call 108 or 112."
        };
    }

    if (msg.includes('water') || msg.includes('boil') || msg.includes('purify')) {
        return {
            action: 'speak',
            responseText: "For safe drinking water, boil vigorously for at least 3 minutes, or use certified 0.2-micron filtration. Drinking 2.5 to 3 liters of clean water daily supports immune response and renal excretion."
        };
    }

    if (msg.includes('air') || msg.includes('pollution') || msg.includes('aqi') || msg.includes('smog')) {
        return {
            action: 'speak',
            responseText: "When AQI exceeds 150, limit intense outdoor cardiovascular workouts. Use N95/FFP2 masks outdoors, operate HEPA filtration indoors, and stay hydrated to clear respiratory mucus."
        };
    }

    if (msg.includes('dengue') || msg.includes('mosquito') || msg.includes('malaria')) {
        return {
            action: 'speak',
            responseText: "Vector-borne prevention essentials: eliminate standing water containers around your living space, apply DEET or Picaridin repellent, wear light-colored long clothing, and sleep under insect nets."
        };
    }

    return {
        action: 'speak',
        responseText: "I can open a tool for you or answer a few basic questions about water, air quality and mosquitoes. I can't assess that message. For symptoms, open the Symptom Checker or talk to a doctor. In an emergency, call 108 or 112."
    };
}

export async function chatWithBotOffline(
    history: { role: 'user' | 'model'; parts: string }[],
    message: string,
    language: string = 'en'
): Promise<BotCommandResponse> {
    return getBotCommandOffline(message, language);
}

/**
 * Offline Regional Health Forecast
 */
export async function getHealthForecastOffline(
    coords: { lat: number; lng: number },
    language: string = 'en'
): Promise<HealthForecast> {
    const locName = await resolveRealisticLocationName(coords.lat, coords.lng);
    const lat = Math.abs(coords.lat);
    const isTropical = lat < 25;
    
    return {
        locationName: locName,
        summary: `General health guidance for a ${isTropical ? 'tropical' : 'non-tropical'} area. It is not a forecast: GeoSick has no live weather, air or disease data.`,
        riskFactors: [
            {
                name: "Mosquito Bites",
                level: isTropical ? "High" : "Low",
                description: isTropical ? "Mosquitoes that spread dengue and malaria are common in many tropical places, mostly in and after the rains." : "Lower in most cooler places, but it can rise in warm months."
            },
            {
                name: "Heat and Sun",
                level: isTropical ? "High" : "Moderate",
                description: "Strong midday sun can cause sunburn and heat illness. Check your local weather service before long outdoor work."
            },
            {
                name: "Air Quality",
                level: "Moderate",
                description: "This changes from day to day. Check an official source for the current index, above all if you have asthma or heart disease."
            }
        ],
        recommendations: [
            "Drink enough water, and more in hot weather, unless a doctor has told you to limit fluids.",
            "Use repellent with DEET or picaridin where mosquitoes are common.",
            "Use shade, a hat and sunscreen at midday.",
            "Move exercise indoors when the official air quality index is high."
        ]
    };
}

/**
 * Built-in general advisories. These are not live: each one links to the official source to check.
 */
export async function getLiveHealthAlertsOffline(): Promise<Alert[]> {
    const fetchedAt = Date.now();
    const base = { fetchedAt, country: 'General guidance', source: 'global' as const };
    return [
        {
            ...base, id: 'advisory-flu', category: 'disease', title: 'Seasonal flu and RSV', location: 'Worldwide',
            detailedInfo: 'Flu and RSV spread more in colder or rainy months, mostly indoors and in crowded places.',
            threatAnalysis: 'Young children, older adults, pregnant women and people with long-term illness are at higher risk.',
            sources: [{ title: 'WHO Disease Outbreak News', uri: 'https://www.who.int/emergencies/disease-outbreak-news' }]
        },
        {
            ...base, id: 'advisory-air', category: 'air', title: 'Winter smog in North India', location: 'Indo-Gangetic Plain', country: 'India',
            detailedInfo: 'Still winter air, traffic, industry and crop burning often raise particle pollution from about October to January.',
            threatAnalysis: 'Polluted air can trigger asthma and strain the heart and lungs. Check the current index before going out.',
            lat: 28.7041, lng: 77.1025,
            sources: [{ title: 'Central Pollution Control Board (CPCB)', uri: 'https://cpcb.nic.in/' }]
        },
        {
            ...base, id: 'advisory-dengue', category: 'disease', title: 'Dengue in and after the rainy season', location: 'Tropical South and Southeast Asia',
            detailedInfo: 'Aedes mosquitoes breed in clean standing water around homes and bite mostly in the daytime.',
            threatAnalysis: 'See a doctor for high fever with severe headache, pain behind the eyes, vomiting or bleeding.',
            lat: 13.0827, lng: 80.2707,
            sources: [{ title: 'National Center for Vector Borne Diseases Control', uri: 'https://ncvbdc.mohfw.gov.in/' }]
        },
        {
            ...base, id: 'advisory-heat', category: 'heat', title: 'Extreme heat in summer', location: 'Middle East and South Asia',
            detailedInfo: 'High heat with humidity stops the body from cooling itself.',
            threatAnalysis: 'Confusion, fainting or hot dry skin can mean heat stroke, which is an emergency.',
            lat: 25.2048, lng: 55.2708,
            sources: [{ title: 'World Meteorological Organization', uri: 'https://worldweather.wmo.int/' }]
        },
        {
            ...base, id: 'advisory-water', category: 'environmental', title: 'Unsafe water after floods', location: 'Flood-prone areas',
            detailedInfo: 'Flood water can carry sewage into wells and pipes. Boil or treat water before drinking.',
            threatAnalysis: 'Diarrhoea can cause dangerous dehydration, above all in small children.',
            lat: 22.5726, lng: 88.3639,
            sources: [{ title: 'Integrated Disease Surveillance Programme (IDSP)', uri: 'https://idsp.mohfw.gov.in/' }]
        }
    ];
}

/**
 * General advice for the user's position. No local surveillance data is available to the app.
 */
export async function getLocalHealthAlertsOffline(lat: number, lng: number): Promise<Alert[]> {
    const locName = await resolveRealisticLocationName(lat, lng);
    const tropical = Math.abs(lat) < 25;
    return [
        {
            id: `advisory-local-${lat.toFixed(2)}-${lng.toFixed(2)}`,
            fetchedAt: Date.now(),
            title: `General health advice for ${locName}`,
            location: locName,
            country: 'General guidance',
            category: 'disease',
            detailedInfo: tropical
                ? 'This is a tropical area. Remove standing water, use mosquito repellent and drink safe water.'
                : 'Wash hands often, stay up to date with vaccines and check official air quality figures.',
            threatAnalysis: 'GeoSick has no live health data for this place. Check your local health department for current alerts.',
            lat,
            lng,
            sources: [{ title: 'WHO Disease Outbreak News', uri: 'https://www.who.int/emergencies/disease-outbreak-news' }],
            source: 'local'
        }
    ];
}

/**
 * Common health topics for a city. The app has no case counts, trends or air readings for any city.
 */
export async function getCityHealthSnapshotOffline(cityName: string, country: string): Promise<CityHealthSnapshot> {
    const place = findPlaceOffline(cityName);
    const tropical = place ? Math.abs(place.lat) < 25 : false;
    const unknown = { reportedCases: 'No data in this app', trend: 'Unknown' as const };
    return {
        cityName: cityName.charAt(0).toUpperCase() + cityName.slice(1),
        country,
        lastUpdated: 'Built-in guidance',
        overallSummary: `General health topics for ${cityName}. This is fixed guidance, not a report on current conditions.`,
        diseases: [
            ...(tropical ? [{
                name: 'Mosquito-borne fevers', summary: 'Dengue and malaria are possible in many tropical cities, mostly in and after the rains.',
                affectedDemographics: 'Everyone; more severe in pregnancy and in small children', ...unknown
            }] : []),
            {
                name: 'Flu, colds and other respiratory infections', summary: 'These spread in crowded indoor places, with seasonal peaks.',
                affectedDemographics: 'More severe in young children, older adults and people with long-term illness', ...unknown
            },
            {
                name: 'Asthma and allergies', summary: 'Traffic fumes, dust and pollen can trigger symptoms.',
                affectedDemographics: 'People with asthma or allergies', ...unknown
            }
        ],
        dataDisclaimer: 'This app holds no case counts or air quality readings. Check the linked official sources and your local health department.',
        sources: [
            { title: 'WHO Global Health Observatory', uri: 'https://www.who.int/data/gho' },
            { title: 'WHO Disease Outbreak News', uri: 'https://www.who.int/emergencies/disease-outbreak-news' }
        ]
    };
}
