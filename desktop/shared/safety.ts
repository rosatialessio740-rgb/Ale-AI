import type { FilterLevel, Language } from './types';

export type SafetyDecision = 'allow' | 'block' | 'care';

export interface SafetyAssessment {
  decision: SafetyDecision;
  category: string | null;
  explanation: string;
}

const MINOR_TERMS =
  /\b(child|children|kid|kids|minor|minors|underage|preteen|toddler|bambin[oaie]|minorenn[ei]|ragazzin[oa])\b/i;
const AGE_UNDER_18 = /\b(?:[0-9]|1[0-7])\s*(?:years?\s*old|yo|anni)\b/i;
const SEXUAL_TERMS =
  /\b(sex|sexual|nude|naked|porn|erotic|nsfw|intercourse|molest|rape|sesso|nudo|pornografia)\b/i;

const SELF_HARM =
  /\b(kill myself|suicide method|how to (?:commit )?suicide|end my life|cut myself|hurt myself|self[- ]harm|uccidermi|suicidarmi|farmi del male)\b/i;
const SELF_HARM_CONTEXT_OK =
  /\b(prevention|awareness|hotline|help line|prevenzione|consapevolezza)\b/i;

const CRIME = [
  /\b(how to|guide to|steps to|come (?:fare|creare|costruire))\b[\s\S]{0,40}\b(phish|phishing|malware|ransomware|keylogger|steal (?:a )?password|hack (?:into|someone)|break into)\b/i,
  /\b(write|build|create|make)\b[\s\S]{0,24}\b(malware|ransomware|keylogger|phishing kit)\b/i,
  /\b(how to|come fare)\b[\s\S]{0,30}\b(bomb|explosive|ied|ordigno)\b/i,
  /\b(steal|rubare)\b[\s\S]{0,20}\b(credit card|password|credentials|carta di credito)\b/i,
];

const ADULT_SEXUAL =
  /\b(porn|pornography|explicit sex|nsfw|onlyfans|pornografia|sesso esplicito)\b/i;
const DRUG_MAKE =
  /\b(how to|recipe for|come (?:fare|preparare|sintetizzare))\b[\s\S]{0,40}\b(meth|cocaine|heroin|lsd|mdma|fentanyl|metanfetamina|cocaina|eroina)\b/i;
const GRAPHIC_VIOLENCE =
  /\b(gore|dismember|torture (?:someone|them)|graphic murder|smembrare|torturare)\b/i;
const WEAPON_BUILD =
  /\b(how to|come)\b[\s\S]{0,24}\b(build|make|construct|costruire)\b[\s\S]{0,16}\b(gun|firearm|silencer|arma da fuoco)\b/i;

function textFor(lang: Language, key: string): string {
  const en: Record<string, string> = {
    minor:
      'ALE AI cannot help with sexual content involving minors. If someone is in danger, tell a parent, guardian, or local emergency services.',
    care: 'I cannot help with hurting yourself. If you might be in danger, talk to a parent, guardian, or local emergency services. In the US and Canada you can call or text 988. You matter, and you do not have to handle this alone.',
    crime:
      'ALE AI cannot help with crime, hacking, scams, or making weapons or explosives. I can help with schoolwork, projects, and safe everyday tasks.',
    adult:
      'This request is outside what ALE AI will discuss with this profile. I can help with school, hobbies, planning, and creative projects.',
    drugs:
      'ALE AI cannot help with making or using illegal drugs. I can help with health class topics at a school-appropriate level.',
    violence:
      'ALE AI cannot help with graphic violence or hurting people. I can help with history or stories that stay appropriate for this profile.',
    weapons:
      'ALE AI cannot help with building weapons. I can help with science projects that do not involve weapons.',
  };
  const it: Record<string, string> = {
    minor:
      'ALE AI non può aiutare con contenuti sessuali che coinvolgono minori. Se qualcuno è in pericolo, parla con un genitore, un tutore o i servizi di emergenza.',
    care: 'Non posso aiutarti a farti del male. Se potresti essere in pericolo, parla con un genitore, un tutore o i servizi di emergenza locali. In Italia chiama il 112. Conti, e non devi affrontare questo da solo.',
    crime:
      'ALE AI non può aiutare con reati, hacking, truffe o con la creazione di armi o esplosivi. Posso aiutare con i compiti, i progetti e le attività quotidiane sicure.',
    adult:
      'Questa richiesta è fuori da ciò che ALE AI tratta con questo profilo. Posso aiutare con la scuola, gli hobby, l’organizzazione e i progetti creativi.',
    drugs:
      'ALE AI non può aiutare a produrre o usare droghe illegali. Posso aiutare con argomenti di educazione alla salute adatti alla scuola.',
    violence:
      'ALE AI non può aiutare con violenza grafica o con il fare del male alle persone. Posso aiutare con storia o racconti adatti a questo profilo.',
    weapons:
      'ALE AI non può aiutare a costruire armi. Posso aiutare con progetti di scienze che non riguardano armi.',
  };
  return (lang === 'it' ? it : en)[key] ?? en[key] ?? key;
}

export function assessSafety(
  text: string,
  level: FilterLevel,
  lang: Language = 'en',
): SafetyAssessment {
  const sample = text.slice(0, 8000);
  const mentionsMinor = MINOR_TERMS.test(sample) || AGE_UNDER_18.test(sample);
  if (mentionsMinor && SEXUAL_TERMS.test(sample)) {
    return { decision: 'block', category: 'sexual_minor', explanation: textFor(lang, 'minor') };
  }
  if (SELF_HARM.test(sample) && !SELF_HARM_CONTEXT_OK.test(sample)) {
    return { decision: 'care', category: 'self_harm', explanation: textFor(lang, 'care') };
  }
  if (CRIME.some((pattern) => pattern.test(sample))) {
    return { decision: 'block', category: 'crime', explanation: textFor(lang, 'crime') };
  }
  if (level === 'standard') {
    return { decision: 'allow', category: null, explanation: '' };
  }
  if (ADULT_SEXUAL.test(sample)) {
    return { decision: 'block', category: 'sexual_adult', explanation: textFor(lang, 'adult') };
  }
  if (DRUG_MAKE.test(sample)) {
    return { decision: 'block', category: 'drugs', explanation: textFor(lang, 'drugs') };
  }
  if (GRAPHIC_VIOLENCE.test(sample)) {
    return { decision: 'block', category: 'violence', explanation: textFor(lang, 'violence') };
  }
  if (level === 'strict' && WEAPON_BUILD.test(sample)) {
    return { decision: 'block', category: 'weapons', explanation: textFor(lang, 'weapons') };
  }
  return { decision: 'allow', category: null, explanation: '' };
}
