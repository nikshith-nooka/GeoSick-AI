/**
 * Emergency wording checks shared by the symptom checker, the chatbot and the mood check-in.
 * Plain pattern matching: it over-triages on purpose (it does not understand "no chest pain")
 * and can still miss emergencies, so the UI must always keep the emergency numbers visible.
 */

export const TELE_MANAS = '14416';
export const VANDREVALA = '+91 9999 666 555';

const MEDICAL_RED_FLAGS: [RegExp, string][] = [
    [/chest.{0,20}(pain|pressure|tight|hurt|heavy|crush|squeez)|(pain|pressure|tight|hurt|crush|squeez)\w*.{0,20}chest|heart attack|(सीने|छाती) में दर्द|ఛాతీ ?(లో)? నొప్పి/, 'Chest pain or pressure'],
    [/(difficult|trouble|struggl|hard|unable|can'?t|cannot|can not|problem).{0,12}breath|short(ness)? of breath|breathless|not breathing|choking|gasping|साँ?ं?स (लेने|नहीं|फूल)|శ్వాస|ఊపిరి/, 'Difficulty breathing'],
    [/blue lips|lips.{0,15}blue|cyanosis/, 'Blue lips (low oxygen)'],
    [/fainting|fainted|unconscious|unresponsive|passed out|collapsed|syncope|black(ed|ing)? ?out|बेहोश|స్పృహ/, 'Fainting or loss of consciousness'],
    [/bleeding gums|gums.{0,10}bleeding|(severe|heavy|uncontrolled) bleeding|bleeding (a lot|heavily|won'?t stop)|(won'?t|not|doesn'?t) stop bleeding|petechiae|(black|tarry|bloody) stool|(vomit|cough|throw)\w* (up )?blood|blood in (my |the )?(stool|vomit|urine)|खून की उल्टी/, 'Serious or unexplained bleeding'],
    [/persistent vomiting|(can'?t|cannot|unable to) (keep|drink)|vomiting everything/, 'Cannot keep fluids down'],
    [/confusion|confused|stiff neck|slurred speech|seizure|convulsion|stroke|fac(e|ial).{0,10}droop|(weak|numb)\w*.{0,25}one side|one side.{0,25}(weak|numb)|(worst|sudden severe) headache/, 'Possible brain or nervous system emergency'],
    [/(swelling|swollen).{0,20}(tongue|throat|lips|face)|(tongue|throat|lips|face).{0,20}(swelling|swollen|swelled|closing)|anaphyla/, 'Possible severe allergic reaction'],
    [/overdos|(?<!food )poison(ed|ing)|(drank|swallowed).{0,20}(bleach|pesticide|acid|chemical)|snake ?bite|bitten by a snake/, 'Possible poisoning, overdose or snake bite'],
    [/pregnan.{0,60}bleed|bleed.{0,60}pregnan/, 'Bleeding in pregnancy'],
];

const SELF_HARM = /suicid|kill(ing)? myself|end(ing)? (my life|it all)|(hurt|harm|cut)(t?ing)? myself|self.?harm|(want|wish) (to die|i was dead|i were dead)|don'?t want to (live|be alive)|better off dead|tak(e|ing) my (own )?life|no reason to live|आत्महत्या|ఆత్మహత్య/;

export function detectRedFlags(input: string): { medical: string[]; selfHarm: boolean } {
    const text = (input || '').toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ');
    return {
        medical: MEDICAL_RED_FLAGS.filter(([re]) => re.test(text)).map(([, label]) => label),
        selfHarm: SELF_HARM.test(text),
    };
}
