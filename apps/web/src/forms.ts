import { genders, type Gender, type OwnProfile, type ProfileInput } from './api';

export interface ProfileDraft {
  name: string;
  city: string;
  gender: string;
  preferredGenders: Gender[];
  minAge: string;
  maxAge: string;
  bio: string;
  idealWeekend: string;
  interests: string;
  relationshipIntent: string;
}

export function draftFrom(profile: OwnProfile | null): ProfileDraft {
  return {
    name: profile?.name ?? '', city: profile?.city ?? '', gender: profile?.gender ?? '',
    preferredGenders: profile?.preferredGenders ?? [], minAge: String(profile?.minAge ?? 18),
    maxAge: String(profile?.maxAge ?? 65), bio: profile?.bio ?? '', idealWeekend: profile?.idealWeekend ?? '',
    interests: profile?.interests.join(', ') ?? '', relationshipIntent: profile?.relationshipIntent ?? '',
  };
}

export function validateProfile(draft: ProfileDraft): ProfileInput {
  const name = draft.name.trim();
  const city = draft.city.trim();
  const gender = genders.find(([id]) => id === draft.gender)?.[0];
  if (!name || name.length > 60) throw new Error('Enter a name of 1–60 characters.');
  if (!city || city.length > 80) throw new Error('Enter a city of 1–80 characters.');
  if (!gender) throw new Error('Choose your gender.');
  if (!draft.preferredGenders.length) throw new Error('Choose at least one preferred gender.');
  const minAge = Number(draft.minAge);
  const maxAge = Number(draft.maxAge);
  if (!/^\d{1,4}$/.test(draft.minAge) || !/^\d{1,4}$/.test(draft.maxAge) || minAge < 18 || maxAge < minAge) {
    throw new Error('Enter a valid age range starting at 18.');
  }
  const interests = draft.interests.split(',').map(interest => interest.trim()).filter(Boolean);
  if (interests.length > 10 || interests.some(interest => interest.length > 30)) {
    throw new Error('Enter up to 10 interests of 30 characters or fewer.');
  }
  if (draft.bio.length > 500 || draft.idealWeekend.length > 300 || draft.relationshipIntent.length > 120) {
    throw new Error('Shorten the bio or prompts to the length shown.');
  }
  return {
    name, city, gender, preferredGenders: draft.preferredGenders, minAge, maxAge,
    bio: draft.bio.trim(), idealWeekend: draft.idealWeekend.trim(), interests, relationshipIntent: draft.relationshipIntent.trim(),
  };
}

export function isAdult(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const birth = new Date(value);
  if (!Number.isFinite(+birth) || birth.toISOString().slice(0, 10) !== value) return false;
  const today = new Date().toISOString().slice(0, 10);
  const age = Number(today.slice(0, 4)) - Number(value.slice(0, 4)) - Number(today.slice(5) < value.slice(5));
  return age >= 18;
}
