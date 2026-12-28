import type { CitizenProfile, UserProfile } from "./types.js";

const FORBIDDEN_FULL_ID_KEYS = new Set([
  "aadhaar",
  "aadhaarFull",
  "aadhaarNumber",
  "pan",
  "panFull",
  "panNumber",
  "rationCard",
  "rationCardFull",
  "rationCardNumber",
  "abha",
  "abhaFull",
  "abhaNumber",
]);

function trimString(val: unknown, maxLen = 120): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function parseOptionalNumber(val: unknown, fieldName: string): number | null {
  if (val === undefined || val === null || val === "") return null;
  const num = typeof val === "number" ? val : Number(String(val).trim());
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${fieldName} must be a valid non-negative number.`);
  }
  return num;
}

function parseOptionalBoolean(val: unknown): boolean | null {
  if (val === undefined || val === null || val === "") return null;
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const norm = val.trim().toLowerCase();
    if (norm === "true" || norm === "yes") return true;
    if (norm === "false" || norm === "no") return false;
  }
  return null;
}

function validateLast4(
  val: unknown,
  label: string,
  digitsOnly: boolean
): string {
  if (val === undefined || val === null) return "";
  const raw = String(val).trim();
  if (raw === "") return "";
  if (raw.length !== 4) {
    throw new Error(
      `${label} must be exactly the last 4 ${digitsOnly ? "digits" : "characters"} only. Never enter full ID numbers.`
    );
  }
  const pattern = digitsOnly ? /^\d{4}$/ : /^[A-Za-z0-9]{4}$/;
  if (!pattern.test(raw)) {
    throw new Error(
      `${label} must contain 4 ${digitsOnly ? "digits (0-9)" : "letters/digits"} only.`
    );
  }
  return raw.toUpperCase();
}

export function computeAgeFromDob(dob: string, refDate = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const parts = dob.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (!year || !month || !day) return null;

  const birth = new Date(Date.UTC(year, month - 1, day));
  if (
    birth.getUTCFullYear() !== year ||
    birth.getUTCMonth() !== month - 1 ||
    birth.getUTCDate() !== day
  ) {
    return null;
  }

  let age = refDate.getUTCFullYear() - year;
  const mDiff = refDate.getUTCMonth() + 1 - month;
  if (mDiff < 0 || (mDiff === 0 && refDate.getUTCDate() < day)) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

export function createEmptyUserProfile(userId: string): UserProfile {
  return {
    userId,
    name: "",
    age: null,
    dateOfBirth: "",
    gender: "",
    state: "",
    district: "",
    email: "",
    phone: "",
    occupation: "",
    annualIncome: null,
    category: "",
    student: null,
    disability: null,
    landOwned: null,
    taxpayer: null,
    aadhaarLast4: "",
    panLast4: "",
    rationCardLast4: "",
    abhaLast4: "",
    updatedAt: "",
  };
}

export function validateUserProfileInput(
  userId: string,
  rawBody: unknown
): UserProfile {
  if (!rawBody || typeof rawBody !== "object") {
    throw new Error("Profile payload must be an object.");
  }

  const obj = rawBody as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_FULL_ID_KEYS.has(key)) {
      throw new Error(
        `Full ID field '${key}' is not allowed. Only optional last 4 digits may be stored.`
      );
    }
  }

  const dateOfBirth = trimString(obj.dateOfBirth, 10);
  if (dateOfBirth && computeAgeFromDob(dateOfBirth) === null) {
    throw new Error("Date of birth must be a valid YYYY-MM-DD date.");
  }

  let age = parseOptionalNumber(obj.age, "Age");
  if (age === null && dateOfBirth) {
    age = computeAgeFromDob(dateOfBirth);
  }
  if (age !== null && age > 130) {
    throw new Error("Age must be 130 or less.");
  }

  const email = trimString(obj.email, 160).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Please enter a valid email address.");
  }

  const phone = trimString(obj.phone, 20);
  if (phone && !/^[+\d\s()-]{7,20}$/.test(phone)) {
    throw new Error("Please enter a valid phone number.");
  }

  return {
    userId,
    name: trimString(obj.name, 120),
    age,
    dateOfBirth,
    gender: trimString(obj.gender, 40),
    state: trimString(obj.state, 80),
    district: trimString(obj.district, 80),
    email,
    phone,
    occupation: trimString(obj.occupation, 80),
    annualIncome: parseOptionalNumber(obj.annualIncome, "Annual income"),
    category: trimString(obj.category, 40),
    student: parseOptionalBoolean(obj.student),
    disability: parseOptionalBoolean(obj.disability),
    landOwned: parseOptionalNumber(obj.landOwned, "Land owned"),
    taxpayer: parseOptionalBoolean(obj.taxpayer),
    aadhaarLast4: validateLast4(obj.aadhaarLast4, "Aadhaar last 4 digits", true),
    panLast4: validateLast4(obj.panLast4, "PAN last 4 characters", false),
    rationCardLast4: validateLast4(obj.rationCardLast4, "Ration card last 4", false),
    abhaLast4: validateLast4(obj.abhaLast4, "ABHA last 4 digits", true),
    updatedAt: new Date().toISOString(),
  };
}

export function userProfileToSolverProfile(profile: UserProfile): CitizenProfile {
  const occ = profile.occupation ? profile.occupation.trim().toLowerCase() : null;
  const derivedStudent =
    profile.student !== null ? profile.student : occ === "student" ? true : null;

  return {
    age: profile.age,
    gender: profile.gender ? profile.gender.trim().toLowerCase() : null,
    state: profile.state || null,
    district: profile.district || null,
    occupation: occ,
    annual_household_income: profile.annualIncome,
    annual_income: profile.annualIncome,
    category: profile.category || null,
    is_student: derivedStudent,
    student: derivedStudent,
    has_disability: profile.disability,
    disability: profile.disability,
    land_acres: profile.landOwned,
    land_owned: profile.landOwned,
    is_income_tax_payer: profile.taxpayer,
    taxpayer: profile.taxpayer,
  };
}
