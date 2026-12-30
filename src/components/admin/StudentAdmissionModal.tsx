import React, { useState, useEffect, useId, useMemo, useRef } from 'react';
import {
  GraduationCap,
  User as UserIcon,
  ShieldCheck,
  Wallet,
  Camera,
  X,
  CheckCircle2,
  Printer,
  Share2,
  ArrowRight,
  ArrowLeft,
  Building2,
  Banknote,
  AlertCircle,
  RotateCcw,
  Users,
  Plus,
  Copy,
  Check,
  KeyRound,
  Phone,
  MessageCircle,
  Link2,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { cn } from '@/lib/utils';
import {
  Class,
  User,
  DiscountPolicyType,
  StudentDocumentsChecklist,
} from '@/types';
import {
  DISCOUNT_POLICIES,
  calculateDiscountedFee,
  convertNumberToWords,
  todayLocalYmd,
} from '@/lib/financeEngine';
import {
  generateNextRegNo,
  admitStudentWithInitialFees,
  AdmitStudentResult,
} from '@/lib/DataManager';
import {
  findFamilyMatches,
  linkFamilyHousehold,
} from '@/lib/users/userLifecycleEngine';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';
import {
  findDuplicateStudentMatches,
  formatDuplicateAdmissionError,
  formatDuplicateReasonLabel,
  resolveStudentFatherName,
} from '@/lib/studentIdentity';
import { openWhatsApp } from '@/lib/whatsapp';
import { validatePasswordStrength } from '@/lib/security/credentialCrypto';
import {
  compressProfilePhotoFile,
  uploadProfilePhotoDataUrl,
} from '@/lib/storage/profilePhotoStorage';
import { updateUser } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  getFinanceLaunchConfig,
  isOtherChargeActiveForCycle,
  getEffectiveBillingCycle,
} from '@/lib/finance/launchConfig';

export interface StudentAdmissionModalProps {
  isOpen: boolean;
  onClose: () => void;
  classes: Class[];
  existingUsers?: User[];
  defaultClassId?: string;
  onSuccess?: (result: AdmitStudentResult) => void;
  recordedBy?: string;
  recordedByRole?: string;
}

type WizardStep = 1 | 2 | 3;

function formatCnicDigits(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 13);
  if (digits.length <= 5) return digits;
  if (digits.length <= 12) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
}

export function StudentAdmissionModal({
  isOpen,
  onClose,
  classes,
  existingUsers = [],
  defaultClassId,
  onSuccess,
  recordedBy,
  recordedByRole,
}: StudentAdmissionModalProps) {
  const { user: authUser, activeTenant } = useAuth();
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    [activeTenant]
  );
  const admissionFormId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const touchedFeeFieldsRef = useRef({
    monthlyFee: false,
    admissionFee: false,
    annualCharges: false,
    otherCharges: false,
  });

  const [step, setStep] = useState<WizardStep>(1);
  const [step1Touched, setStep1Touched] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [completedResult, setCompletedResult] = useState<AdmitStudentResult | null>(null);
  const [copiedParentAccess, setCopiedParentAccess] = useState(false);

  // Section 1: Student & Guardian Profile + Photo
  const [regNo, setRegNo] = useState('');
  const [isRegNoCustom, setIsRegNoCustom] = useState(false);
  const [name, setName] = useState('');
  const [fatherName, setFatherName] = useState('');
  const [classId, setClassId] = useState('');
  const [phone, setPhone] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [sameAsCallPhone, setSameAsCallPhone] = useState(true);
  const [email, setEmail] = useState('');
  const [previousSchoolName, setPreviousSchoolName] = useState('');
  const [address, setAddress] = useState('');
  const [admissionDate, setAdmissionDate] = useState(() => todayLocalYmd());
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [confirmCapacityOverride, setConfirmCapacityOverride] = useState(false);
  const [pin, setPin] = useState('');
  const [profilePic, setProfilePic] = useState('');
  const [createParentAccount, setCreateParentAccount] = useState(true);

  // Section 2: NADRA & Verified Document Checklist
  const [bFormNumber, setBFormNumber] = useState('');
  const [fatherCnic, setFatherCnic] = useState('');
  const [documents, setDocuments] = useState<StudentDocumentsChecklist>({
    schoolCertAttached: false,
    formBAttached: false,
    fatherCnicAttached: false,
    picsAttached: false,
  });

  // Section 3: Fee Structure, Smart Discount & Instant Counter Collection
  const [admissionEntryMode, setAdmissionEntryMode] = useState<'existing' | 'new'>(() =>
    todayLocalYmd() < launchConfig.launchStartDate ? 'existing' : 'new'
  );
  const [skipInitialMonthlyChallan, setSkipInitialMonthlyChallan] = useState(true);
  const [monthlyFee, setMonthlyFee] = useState('');
  const [admissionFee, setAdmissionFee] = useState('');
  const [annualCharges, setAnnualCharges] = useState('');
  const [otherCharges, setOtherCharges] = useState('');
  const [discountType, setDiscountType] = useState<DiscountPolicyType>('None');
  const [collectInitialFeeNow, setCollectInitialFeeNow] = useState(false);
  const [initialFeeCollected, setInitialFeeCollected] = useState('');
  const [initialFeeMode, setInitialFeeMode] = useState<'cash' | 'bank'>('cash');
  const [householdId, setHouseholdId] = useState('');
  const [confirmNotDuplicate, setConfirmNotDuplicate] = useState(false);

  const effectiveEntryCycle = useMemo(() => {
    const rawAdm = admissionDate?.trim();
    const parsedAdm = rawAdm
      ? new Date(rawAdm.includes('T') ? rawAdm : `${rawAdm}T12:00:00`)
      : new Date();
    const safeDate = Number.isNaN(parsedAdm.getTime()) ? new Date() : parsedAdm;
    return getEffectiveBillingCycle(activeTenant, safeDate);
  }, [admissionDate, activeTenant]);
  const effectiveEntryCycleLabel = `${effectiveEntryCycle.month} ${effectiveEntryCycle.year}`;

  const selectedClass = classes.find((c) => c.id === classId);
  const classEnrollmentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const u of existingUsers) {
      if (
        u.role === 'student' &&
        !u.isArchived &&
        u.status !== 'inactive' &&
        u.classId
      ) {
        counts.set(u.classId, (counts.get(u.classId) || 0) + 1);
      }
    }
    return counts;
  }, [existingUsers]);
  const selectedClassEnrolledCount = selectedClass
    ? classEnrollmentCounts.get(selectedClass.id) || 0
    : 0;
  const selectedClassMaxStudents =
    selectedClass && typeof selectedClass.maxStudents === 'number' && selectedClass.maxStudents > 0
      ? selectedClass.maxStudents
      : 0;
  const isClassAtCapacity =
    selectedClassMaxStudents > 0 && selectedClassEnrolledCount >= selectedClassMaxStudents;
  const canOverrideClassCapacity = ['admin', 'principal', 'superadmin'].includes(
    String(authUser?.role || recordedByRole || '').toLowerCase()
  );
  const isCapacityBlocked = isClassAtCapacity && !(canOverrideClassCapacity && confirmCapacityOverride);
  const familyMatches = useMemo(
    () =>
      findFamilyMatches({
        fatherName,
        fatherCnic,
        phone,
        whatsappPhone: sameAsCallPhone ? phone : whatsappPhone,
        users: existingUsers,
      }),
    [fatherName, fatherCnic, phone, whatsappPhone, sameAsCallPhone, existingUsers]
  );
  const duplicateMatches = useMemo(
    () =>
      findDuplicateStudentMatches(
        {
          name,
          fatherName,
          classId,
          phone,
          whatsappPhone: sameAsCallPhone ? phone : whatsappPhone,
          bFormNumber,
          regNo: isRegNoCustom ? regNo.trim() : undefined,
          tenantId: authUser?.tenantId,
        },
        existingUsers
      ),
    [
      name,
      fatherName,
      classId,
      phone,
      whatsappPhone,
      sameAsCallPhone,
      bFormNumber,
      isRegNoCustom,
      regNo,
      authUser?.tenantId,
      existingUsers,
    ]
  );
  const hasHardDuplicate = duplicateMatches.some((m) => m.severity === 'hard');
  const hasStrongDuplicate = duplicateMatches.length > 0 && !hasHardDuplicate;
  const isDuplicateBlocked = hasHardDuplicate || (hasStrongDuplicate && !confirmNotDuplicate);
  const autoRegNo = useMemo(
    () => generateNextRegNo(existingUsers, selectedClass?.name || classId),
    [existingUsers, selectedClass?.name, classId]
  );

  const resetForm = () => {
    const initialClass =
      (defaultClassId ? classes.find((c) => c.id === defaultClassId) : undefined) || classes[0];
    setStep(1);
    setStep1Touched(false);
    setCompletedResult(null);
    setIsSubmitting(false);
    setCopiedParentAccess(false);
    setIsRegNoCustom(false);
    setRegNo(generateNextRegNo(existingUsers, initialClass?.name));
    setName('');
    setFatherName('');
    setClassId(initialClass?.id || '');
    setPhone('');
    setWhatsappPhone('');
    setSameAsCallPhone(true);
    setEmail('');
    setPreviousSchoolName('');
    setAddress('');
    setAdmissionDate(todayLocalYmd());
    setDateOfBirth('');
    setConfirmCapacityOverride(false);
    setPin('');
    setProfilePic('');
    setCreateParentAccount(true);
    setBFormNumber('');
    setFatherCnic('');
    setDocuments({
      schoolCertAttached: false,
      formBAttached: false,
      fatherCnicAttached: false,
      picsAttached: false,
    });
    setAdmissionEntryMode(
      todayLocalYmd() < launchConfig.launchStartDate ? 'existing' : 'new'
    );
    setSkipInitialMonthlyChallan(true);
    setMonthlyFee('');
    setAdmissionFee('');
    setAnnualCharges('');
    setOtherCharges('');
    touchedFeeFieldsRef.current = {
      monthlyFee: false,
      admissionFee: false,
      annualCharges: false,
      otherCharges: false,
    };
    setDiscountType('None');
    setCollectInitialFeeNow(false);
    setInitialFeeCollected('');
    setInitialFeeMode('cash');
    setHouseholdId('');
    setConfirmNotDuplicate(false);
  };

  useEffect(() => {
    setConfirmNotDuplicate(false);
  }, [name, fatherName, classId, bFormNumber, regNo, phone, whatsappPhone]);

  useEffect(() => {
    setConfirmCapacityOverride(false);
  }, [classId]);

  useEffect(() => {
    if (isOpen) {
      resetForm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Scroll AppModal body back to top cleanly when switching steps or showing completion screen
  useEffect(() => {
    if (!isOpen) return;
    const el = contentRef.current;
    if (!el) return;
    const scrollParent = el.parentElement;
    if (scrollParent && typeof scrollParent.scrollTo === 'function') {
      scrollParent.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, [isOpen, step, completedResult]);

  useEffect(() => {
    if (isOpen && defaultClassId) {
      const target = classes.find((c) => c.id === defaultClassId);
      if (target && classId !== target.id) {
        setClassId(target.id);
      }
    } else if (isOpen && !classId && classes.length > 0) {
      setClassId(classes[0].id);
    }
  }, [isOpen, defaultClassId, classId, classes]);

  useEffect(() => {
    if (isOpen && !isRegNoCustom) {
      setRegNo(autoRegNo);
    }
  }, [isOpen, autoRegNo, isRegNoCustom]);

  // Auto-populate Fee Structure Template from selected Class & Entry Mode
  useEffect(() => {
    if (!isOpen || !selectedClass) return;
    if (!touchedFeeFieldsRef.current.monthlyFee) {
      setMonthlyFee(
        selectedClass.defaultMonthlyFee !== undefined
          ? String(selectedClass.defaultMonthlyFee)
          : ''
      );
    }
    if (admissionEntryMode === 'existing') {
      if (!touchedFeeFieldsRef.current.admissionFee) setAdmissionFee('0');
      if (!touchedFeeFieldsRef.current.annualCharges) setAnnualCharges('0');
      if (!touchedFeeFieldsRef.current.otherCharges) setOtherCharges('0');
      return;
    }
    // Fresh 'new' admission: always pre-fill Admission + Annual + Monthly (even if school-wide Annual cycle is off)
    if (!touchedFeeFieldsRef.current.admissionFee) {
      setAdmissionFee(
        selectedClass.defaultAdmissionFee !== undefined
          ? String(selectedClass.defaultAdmissionFee)
          : ''
      );
    }
    if (!touchedFeeFieldsRef.current.annualCharges) {
      setAnnualCharges(
        selectedClass.defaultAnnualCharges !== undefined
          ? String(selectedClass.defaultAnnualCharges)
          : ''
      );
    }
    const otherActive = isOtherChargeActiveForCycle(
      launchConfig,
      effectiveEntryCycle.month,
      effectiveEntryCycle.year
    );
    if (!touchedFeeFieldsRef.current.otherCharges) {
      setOtherCharges(
        otherActive &&
          selectedClass.defaultOtherCharges !== undefined &&
          selectedClass.defaultOtherCharges > 0
          ? String(selectedClass.defaultOtherCharges)
          : ''
      );
    }
  }, [isOpen, selectedClass, admissionEntryMode, effectiveEntryCycle, launchConfig]);

  const handleSelectAdmissionEntryMode = (mode: 'existing' | 'new') => {
    setAdmissionEntryMode(mode);
    touchedFeeFieldsRef.current.admissionFee = false;
    touchedFeeFieldsRef.current.annualCharges = false;
    touchedFeeFieldsRef.current.otherCharges = false;
    if (mode === 'existing') {
      setAdmissionFee('0');
      setAnnualCharges('0');
      setOtherCharges('0');
      setCollectInitialFeeNow(false);
      setInitialFeeCollected('');
      setSkipInitialMonthlyChallan(true);
    } else {
      setSkipInitialMonthlyChallan(false);
    }
  };

  // Live Fee Calculations (mirroring AddStudentForm.kt)
  const parsedMonthly = Math.max(0, Number(monthlyFee) || 0);
  const parsedAdmission = admissionEntryMode === 'existing' ? 0 : Math.max(0, Number(admissionFee) || 0);
  const parsedAnnual = admissionEntryMode === 'existing' ? 0 : Math.max(0, Number(annualCharges) || 0);
  const parsedOther = admissionEntryMode === 'existing' ? 0 : Math.max(0, Number(otherCharges) || 0);
  const isProfileOnlyMode = admissionEntryMode === 'existing' && skipInitialMonthlyChallan;

  const discountedMonthlyFee = useMemo(
    () => calculateDiscountedFee(parsedMonthly, discountType),
    [parsedMonthly, discountType]
  );
  const monthlyConcessionAmount = Math.max(0, parsedMonthly - discountedMonthlyFee);
  const totalInitialPayable = isProfileOnlyMode
    ? 0
    : parsedAdmission + discountedMonthlyFee + parsedAnnual + parsedOther;

  // Live 4-head waterfall preview when collecting fee at counter
  const parsedCollected = !isProfileOnlyMode && collectInitialFeeNow
    ? Math.max(0, Number(initialFeeCollected) || 0)
    : 0;

  const waterfallPreview = useMemo(() => {
    let rem = parsedCollected;
    const alloc = (due: number) => {
      if (due <= 0) return { due: 0, paid: 0, balance: 0 };
      const paid = rem > 0 ? Math.min(rem, due) : 0;
      rem = Math.max(0, rem - paid);
      return { due, paid, balance: Math.max(0, due - paid) };
    };
    return {
      admission: alloc(parsedAdmission),
      monthly: alloc(discountedMonthlyFee),
      annual: alloc(parsedAnnual),
      other: alloc(parsedOther),
      excess: rem,
    };
  }, [parsedCollected, parsedAdmission, discountedMonthlyFee, parsedAnnual, parsedOther]);

  // Validation checks (matching AddStudentForm.kt invariants + strict QA M-06 rules)
  const todayYmd = todayLocalYmd();
  const normalizedPhoneClean = phone.replace(/[\s-]/g, '');
  const normalizedWhatsappClean = whatsappPhone.replace(/[\s-]/g, '');
  const isNameValid = name.trim().length >= 2;
  const isFatherValid = fatherName.trim().length >= 2;
  const isClassValid = Boolean(classId) && classes.some((c) => c.id === classId);
  const isPkMobile = /^(\+923|923|03)\d{9}$/.test(normalizedPhoneClean);
  const isPhoneValid = isPkMobile;
  const isWhatsappValid =
    sameAsCallPhone ||
    normalizedWhatsappClean.length === 0 ||
    /^(\+923|923|03)\d{9}$/.test(normalizedWhatsappClean);
  const isEmailValid =
    email.trim().length === 0 ||
    /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  const isAdmissionDateValid =
    admissionDate.trim().length === 0 || admissionDate.trim() <= todayYmd;
  const cleanDob = dateOfBirth.trim();
  const isDobFormatValid =
    cleanDob.length === 0 || (/^\d{4}-\d{2}-\d{2}$/.test(cleanDob) && cleanDob <= todayYmd);
  const dobAgeYears = useMemo(() => {
    if (!cleanDob || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDob) || cleanDob > todayYmd) return null;
    const [by, bm, bd] = cleanDob.split('-').map(Number);
    const [ty, tm, td] = todayYmd.split('-').map(Number);
    let age = ty - by;
    if (tm < bm || (tm === bm && td < bd)) age -= 1;
    return age;
  }, [cleanDob, todayYmd]);
  const dobAgeWarning =
    dobAgeYears !== null && (dobAgeYears < 2 || dobAgeYears > 25)
      ? `Unusual school age (${dobAgeYears} yrs). Please double-check Date of Birth.`
      : '';
  const bFormDigits = bFormNumber.replace(/\D/g, '');
  const fatherCnicDigits = fatherCnic.replace(/\D/g, '');
  const isBFormValid = bFormDigits.length === 13;
  const isFatherCnicValid = fatherCnicDigits.length === 0 || fatherCnicDigits.length === 13;
  const pinValidation = useMemo(
    () => (pin.trim() ? validatePasswordStrength(pin.trim(), 'pin') : { valid: true }),
    [pin]
  );
  const isPinValid = pinValidation.valid;
  const rawMonthlyTrimmed = monthlyFee.trim();
  const rawMonthlyNumeric = rawMonthlyTrimmed === '' ? 0 : Number(rawMonthlyTrimmed);
  const isMonthlyNumericNonNegative = Number.isFinite(rawMonthlyNumeric) && rawMonthlyNumeric >= 0;
  const isMonthlyValid = isProfileOnlyMode
    ? isMonthlyNumericNonNegative
    : isMonthlyNumericNonNegative && parsedMonthly > 0;

  const isSection1Valid =
    isNameValid &&
    isFatherValid &&
    isClassValid &&
    !isCapacityBlocked &&
    isPhoneValid &&
    isWhatsappValid &&
    isEmailValid &&
    isAdmissionDateValid &&
    isDobFormatValid &&
    isPinValid &&
    !isDuplicateBlocked;
  const isSection2Valid = isBFormValid && isFatherCnicValid;
  const isFormValid = isSection1Valid && isSection2Valid && isMonthlyValid;

  const missingValidationMessage = useMemo(() => {
    if (!isNameValid) return 'Student full name (minimum 2 characters) is required.';
    if (!isFatherValid) return 'Father / Guardian name (minimum 2 characters) is required.';
    if (!isClassValid) return 'Please select a valid existing classroom / grade level.';
    if (isCapacityBlocked && selectedClass) {
      return `${selectedClass.name} (${selectedClass.section}) is full (${selectedClassEnrolledCount}/${selectedClassMaxStudents} students). Choose another class or confirm Admin capacity override.`;
    }
    if (!isPhoneValid) return 'Valid Pakistani mobile number is required (e.g. 03001234567 or +923001234567).';
    if (!isWhatsappValid) return 'Valid Pakistani WhatsApp mobile number (e.g. 03001234567 or +923001234567) is required or check "Same as Call Number".';
    if (!isEmailValid) return 'Please enter a valid email address (e.g. parent@example.com) or leave it blank.';
    if (!isAdmissionDateValid) return `Admission date cannot be in the future (max ${todayYmd}).`;
    if (!isDobFormatValid) return `Date of Birth cannot be in the future (max ${todayYmd}).`;
    if (!isPinValid) return pinValidation.reason || 'Please choose a stronger 4-digit numeric PIN.';
    if (hasHardDuplicate) return formatDuplicateAdmissionError(duplicateMatches[0]);
    if (hasStrongDuplicate && !confirmNotDuplicate) {
      return 'Possible duplicate student found. Please verify and tick the confirmation box to proceed.';
    }
    if (!isBFormValid) return 'Student B-Form / NADRA ID (13 digits, e.g. 38301-1234567-1) is required for admission.';
    if (!isFatherCnicValid) return 'Father CNIC must be exactly 13 digits when provided.';
    if (!isMonthlyValid) {
      return isProfileOnlyMode
        ? 'Monthly tuition rate must be a valid non-negative number (Rs. 0 or higher).'
        : 'Monthly tuition fee must be greater than Rs. 0.';
    }
    return '';
  }, [
    isNameValid,
    isFatherValid,
    isClassValid,
    isCapacityBlocked,
    selectedClass,
    selectedClassEnrolledCount,
    selectedClassMaxStudents,
    isPhoneValid,
    isWhatsappValid,
    isEmailValid,
    isAdmissionDateValid,
    isDobFormatValid,
    todayYmd,
    isPinValid,
    pinValidation.reason,
    hasHardDuplicate,
    hasStrongDuplicate,
    confirmNotDuplicate,
    duplicateMatches,
    isBFormValid,
    isFatherCnicValid,
    isMonthlyValid,
    isProfileOnlyMode,
  ]);

  const docsVerifiedCount = useMemo(
    () => Object.values(documents).filter(Boolean).length,
    [documents]
  );

  const hasFamilyGraphMatch =
    familyMatches.siblings.length > 0 || familyMatches.matchingParents.length > 0;
  const isHouseholdMatchApplied =
    Boolean(householdId) && householdId === familyMatches.suggestedHouseholdId;

  const handleApplyFamilyMatch = () => {
    if (familyMatches.suggestedDiscount && discountType === 'None') {
      setDiscountType(familyMatches.suggestedDiscount);
    }
    if (familyMatches.suggestedHouseholdId) {
      setHouseholdId(familyMatches.suggestedHouseholdId);
    }
    toast.success(
      familyMatches.suggestedDiscount && discountType === 'None'
        ? `Applied ${familyMatches.suggestedDiscount} & linked Household ${familyMatches.suggestedHouseholdId}`
        : `Linked Household ${familyMatches.suggestedHouseholdId}`
    );
  };

  const renderDuplicateAdmissionBanner = () => {
    if (duplicateMatches.length === 0) return null;
    return (
      <div
        role="alert"
        className={cn(
          'rounded-xl border p-3 space-y-2',
          hasHardDuplicate
            ? 'border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40'
            : 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40'
        )}
      >
        <div className="flex items-start gap-2">
          <AlertCircle
            className={cn(
              'h-4 w-4 shrink-0 mt-0.5',
              hasHardDuplicate
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-amber-600 dark:text-amber-400'
            )}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p
              className={cn(
                'text-xs font-extrabold',
                hasHardDuplicate
                  ? 'text-rose-900 dark:text-rose-100'
                  : 'text-amber-900 dark:text-amber-100'
              )}
            >
              {hasHardDuplicate
                ? 'Duplicate Admission Blocked — Student Already Exists'
                : 'Possible Duplicate Admission Detected'}
            </p>
            <ul className="space-y-1">
              {duplicateMatches.slice(0, 3).map((match) => {
                const matchClass = classes.find((c) => c.id === match.student.classId);
                const matchFather = resolveStudentFatherName({
                  student: match.student,
                  allUsers: existingUsers,
                  fallback: '—',
                });
                const matchReg = match.student.regNo || match.student.schoolId || 'N/A';
                return (
                  <li
                    key={match.student.id}
                    className="text-[11px] text-slate-800 dark:text-slate-200 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                  >
                    <span className="font-bold">{match.student.name}</span>
                    <span className="text-slate-600 dark:text-slate-400">
                      Father: {matchFather}
                    </span>
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700">
                      {matchReg}
                    </span>
                    {matchClass && (
                      <span className="text-slate-600 dark:text-slate-400">
                        {matchClass.name} ({matchClass.section})
                      </span>
                    )}
                    <span
                      className={cn(
                        'text-[10px] font-bold px-1.5 py-0.5 rounded-full',
                        match.severity === 'hard'
                          ? 'bg-rose-200/80 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200'
                          : 'bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200'
                      )}
                    >
                      {match.reasons.map(formatDuplicateReasonLabel).join(' • ')}
                    </span>
                  </li>
                );
              })}
            </ul>
            {hasHardDuplicate ? (
              <p className="text-[11px] font-medium text-rose-700 dark:text-rose-300">
                Registration No or B-Form matches an active student. Change it or edit the existing student instead.
              </p>
            ) : (
              <label className="mt-1.5 flex items-center gap-2 text-[11px] font-semibold text-amber-900 dark:text-amber-100 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={confirmNotDuplicate}
                  onChange={(e) => setConfirmNotDuplicate(e.target.checked)}
                  className="h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                />
                <span>I confirm this is a different student (not a duplicate admission)</span>
              </label>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderFamilyGraphBanner = () => {
    if (!hasFamilyGraphMatch) return null;
    return (
      <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-gradient-to-r from-emerald-50/90 to-indigo-50/80 dark:from-emerald-950/35 dark:to-indigo-950/35 p-3 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                Family Graph Match Detected
              </span>
              {familyMatches.suggestedDiscount && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                  Suggested: {familyMatches.suggestedDiscount}
                </span>
              )}
            </div>

            {familyMatches.siblings.length > 0 && (
              <p className="text-[11px] text-slate-700 dark:text-slate-300">
                <span className="font-semibold">Sibling(s): </span>
                {familyMatches.siblings
                  .map((sib) => {
                    const sibClass = classes.find((c) => c.id === sib.classId);
                    return sibClass
                      ? `${sib.name} (${sibClass.name}${sibClass.section ? ` ${sibClass.section}` : ''})`
                      : sib.name;
                  })
                  .join(', ')}
              </p>
            )}

            {familyMatches.matchingParents.length > 0 && (
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                <span className="font-semibold">Parent Account: </span>
                {familyMatches.matchingParents.map((p) => p.name).join(', ')}
              </p>
            )}
          </div>

          <Button
            type="button"
            size="sm"
            onClick={handleApplyFamilyMatch}
            className={cn(
              'w-full sm:w-auto min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-normal text-center leading-tight',
              isHouseholdMatchApplied
                ? 'bg-emerald-700 hover:bg-emerald-700 text-white'
                : 'bg-indigo-600 hover:bg-indigo-500 text-white'
            )}
          >
            {isHouseholdMatchApplied ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>Household Linked ({householdId})</span>
              </>
            ) : (
              <>
                <Link2 className="h-3.5 w-3.5 shrink-0" />
                <span>Apply Sibling Discount &amp; Link Household</span>
              </>
            )}
          </Button>
        </div>
      </div>
    );
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp']);
    const mime = (file.type || '').toLowerCase();
    const lowerName = (file.name || '').toLowerCase();
    if (mime === 'image/svg+xml' || lowerName.endsWith('.svg')) {
      toast.error('SVG images are not allowed for security reasons. Please upload a PNG, JPEG, or WebP photo.');
      return;
    }
    if (!allowedMimes.has(mime) || !/\.(png|jpe?g|webp)$/i.test(lowerName)) {
      toast.error('Please select a valid raster image file (PNG, JPEG, or WebP only).');
      return;
    }
    const maxBytes = 5 * 1024 * 1024; // 5 MB input limit — compressed to ~20-35 KB before storage
    if (file.size > maxBytes) {
      toast.error('Photo is too large. Please choose an image smaller than 5 MB.');
      return;
    }
    try {
      const compressed = await compressProfilePhotoFile(file, 400, 0.8);
      if (!compressed || /^data:image\/svg/i.test(compressed)) {
        toast.error('Unable to process the selected image. Try a PNG, JPEG, or WebP photo.');
        return;
      }
      setProfilePic(compressed);
      setDocuments((prev) => ({ ...prev, picsAttached: true }));
    } catch {
      toast.error('Failed to compress photo. Please try another image.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step === 1) {
      setStep1Touched(true);
      if (!isSection1Valid) {
        toast.error(missingValidationMessage);
        return;
      }
      setStep(2);
      return;
    }
    if (step === 2) {
      if (!isSection2Valid) {
        toast.error(missingValidationMessage);
        return;
      }
      setStep(3);
      return;
    }
    if (!isFormValid) {
      toast.error(missingValidationMessage);
      if (!isSection1Valid) setStep(1);
      else if (!isSection2Valid) setStep(2);
      return;
    }

    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      if (pin.trim()) {
        const pinCheck = validatePasswordStrength(pin.trim(), 'pin');
        if (!pinCheck.valid) {
          toast.error(pinCheck.reason || 'Please choose a stronger 4-digit PIN.');
          setStep(1);
          setIsSubmitting(false);
          isSubmittingRef.current = false;
          return;
        }
      }
      const normalizedPhone = formatPkPhone(phone);
      const resolvedWhatsapp = sameAsCallPhone
        ? normalizedPhone
        : formatPkPhone(whatsappPhone) || normalizedPhone;

      const resolvedProfilePic = profilePic
        ? (
            await uploadProfilePhotoDataUrl(profilePic, {
              tenantId: authUser?.tenantId,
              role: 'student',
              entityKey: (isRegNoCustom ? regNo.trim() : autoRegNo) || name.trim() || 'student',
            })
          ).url
        : '';

      const result = await admitStudentWithInitialFees({
        regNo: isRegNoCustom ? regNo.trim() : undefined,
        name: name.trim(),
        fatherName: fatherName.trim(),
        classId,
        className: selectedClass ? selectedClass.name : undefined,
        classNameLabel: selectedClass ? `${selectedClass.name} (${selectedClass.section})` : undefined,
        phone: normalizedPhone,
        whatsappPhone: resolvedWhatsapp,
        email: email.trim(),
        address: address.trim(),
        bFormNumber: bFormNumber.trim(),
        fatherCnic: fatherCnic.trim(),
        previousSchoolName: previousSchoolName.trim(),
        admissionDate,
        admissionFee: parsedAdmission,
        monthlyFee: parsedMonthly,
        annualCharges: parsedAnnual,
        otherCharges: parsedOther,
        discountType,
        documents,
        profilePic: resolvedProfilePic,
        pin: pin.trim() || undefined,
        createParentAccount,
        initialFeeCollected: parsedCollected,
        initialFeeMode,
        admissionEntryMode,
        skipInitialMonthlyChallan: isProfileOnlyMode,
        allowDuplicateIdentity: hasStrongDuplicate && confirmNotDuplicate,
        recordedBy: recordedBy || authUser?.name || 'Admissions Office',
        recordedByRole: recordedByRole || authUser?.role || 'principal',
      });

      if (cleanDob) {
        try {
          await updateUser(result.student.id, { dateOfBirth: cleanDob } as Partial<User>);
          (result.student as User & { dateOfBirth?: string }).dateOfBirth = cleanDob;
        } catch {
          toast.warning('Student admitted, but Date of Birth could not be saved.');
        }
      }

      if (householdId) {
        try {
          const linked = await linkFamilyHousehold({
            studentIds: [...familyMatches.siblings.map((s) => s.id), result.student.id],
            parentId: result.parent?.id || familyMatches.matchingParents[0]?.id,
            fatherCnic: fatherCnic.trim(),
            users: [
              ...existingUsers,
              result.student,
              ...(result.parent ? [result.parent] : []),
            ],
            performedBy: recordedBy || authUser?.name || 'Admissions Office',
            performedByRole: recordedByRole || authUser?.role || 'principal',
          });
          result.student.householdId = linked.householdId;
          if (result.parent) {
            result.parent.householdId = linked.householdId;
          }
        } catch {
          toast.warning('Student admitted, but household linking will need manual sync.');
        }
      }

      setCompletedResult(result);
      toast.success(
        result.feeRecords.length === 0
          ? `Added existing student ${result.student.name} (${result.student.regNo}) — no challan created.`
          : parsedCollected > 0
          ? `Admitted ${result.student.name} & collected Rs. ${parsedCollected.toLocaleString()} (${result.initialVoucherNo})`
          : `Student ${result.student.name} admitted (${result.student.regNo})!`
      );
      onSuccess?.(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process student admission.';
      toast.error(msg);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCopyParentCredentials = async () => {
    if (!completedResult) return;
    const studentRegNo = completedResult.student.regNo || completedResult.regNo;
    const isExistingPreserved = completedResult.credentialStatus === 'existing_preserved';
    const parentPass = isExistingPreserved
      ? 'Existing Parent Login & PIN Preserved'
      : completedResult.parentAccessPassword || completedResult.student.parentAccessPassword || '';
    const text = `BLS Parent Portal Access\nStudent: ${completedResult.student.name}\nPortal Login ID (RegNo): ${studentRegNo}\nPassword: ${parentPass}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedParentAccess(true);
      toast.success('Parent Portal credentials copied!');
      setTimeout(() => setCopiedParentAccess(false), 2000);
    } catch {
      toast.error('Unable to copy credentials to clipboard.');
    }
  };

  const handlePrintAdmissionForm = () => {
    const printEl = document.getElementById('bls-admission-form-print-area');
    if (!printEl || !completedResult) return;
    const escapeHtml = (val: string) =>
      val
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    const safeTitleName = escapeHtml(completedResult.student.name || '');
    const safeTitleId = escapeHtml(
      completedResult.student.regNo || completedResult.student.schoolId || ''
    );
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Admission Form - ${safeTitleName} (${safeTitleId})</title>
          <style>
            @page { size: A4 portrait; margin: 12mm; }
            * { box-sizing: border-box; }
            body { margin: 0; padding: 16px; background: #ffffff; color: #0f172a; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
            .max-w-3xl { max-width: 48rem; }
            .mx-auto { margin-left: auto; margin-right: auto; }
            .border-2 { border: 2px solid #047857; }
            .border { border: 1px solid #cbd5e1; }
            .border-emerald-700 { border-color: #047857; }
            .border-emerald-600 { border-color: #059669; }
            .border-slate-400 { border-color: #94a3b8; }
            .border-slate-200 { border-color: #e2e8f0; }
            .border-b { border-bottom-width: 1px; border-bottom-style: solid; }
            .border-t { border-top-width: 1px; border-top-style: solid; }
            .rounded-xl { border-radius: 0.75rem; }
            .rounded-lg { border-radius: 0.5rem; }
            .overflow-hidden { overflow: hidden; }
            .font-sans { font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
            .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
            .bg-blue-800 { background-color: #1e40af; }
            .bg-slate-50 { background-color: #f8fafc; }
            .text-white { color: #ffffff; }
            .text-blue-800 { color: #1e40af; }
            .text-emerald-700 { color: #047857; }
            .text-slate-600 { color: #475569; }
            .text-slate-500 { color: #64748b; }
            .text-slate-400 { color: #94a3b8; }
            .p-5 { padding: 1.25rem; }
            .p-6 { padding: 1.5rem; }
            .p-3 { padding: 0.75rem; }
            .pb-1 { padding-bottom: 0.25rem; }
            .pt-2 { padding-top: 0.5rem; }
            .pt-8 { padding-top: 2rem; }
            .pt-1\\.5 { padding-top: 0.375rem; }
            .mt-0\\.5 { margin-top: 0.125rem; }
            .flex { display: flex; }
            .flex-wrap { flex-wrap: wrap; }
            .flex-1 { flex: 1 1 0%; }
            .shrink-0 { flex-shrink: 0; }
            .items-center { align-items: center; }
            .justify-between { justify-content: space-between; }
            .justify-center { justify-content: center; }
            .grid { display: grid; }
            .grid-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            .grid-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
            .gap-2 { gap: 0.5rem; }
            .gap-6 { gap: 1.5rem; }
            .gap-y-1\\.5 { row-gap: 0.375rem; }
            .space-y-5 > * + * { margin-top: 1.25rem; }
            .space-y-2 > * + * { margin-top: 0.5rem; }
            .w-28 { width: 7rem; }
            .h-32 { height: 8rem; }
            .w-full { width: 100%; }
            .h-full { height: 100%; }
            .object-cover { object-fit: cover; }
            .text-xl { font-size: 1.25rem; line-height: 1.75rem; }
            .text-sm { font-size: 0.875rem; line-height: 1.25rem; }
            .text-xs { font-size: 0.75rem; line-height: 1rem; }
            .text-\\[11px\\] { font-size: 11px; line-height: 1.35; }
            .text-\\[10px\\] { font-size: 10px; line-height: 1.35; }
            .font-black { font-weight: 900; }
            .font-bold { font-weight: 700; }
            .font-semibold { font-weight: 600; }
            .uppercase { text-transform: uppercase; }
            .italic { font-style: italic; }
            .tracking-tight { letter-spacing: -0.025em; }
            .tracking-wider { letter-spacing: 0.05em; }
            .opacity-90 { opacity: 0.9; }
            .opacity-80 { opacity: 0.8; }
            .text-right { text-align: right; }
            .text-center { text-align: center; }
            h1, h2, p { margin: 0; }
            @media print {
              body { margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
              .max-w-3xl { max-width: 100%; width: 100%; }
            }
          </style>
        </head>
        <body>${printEl.innerHTML}</body>
      </html>
    `;
    const result = printHtmlContentSafely(html, {
      title: `Admission Form - ${completedResult.student.name || ''} (${completedResult.student.regNo || completedResult.student.schoolId || ''})`,
      downloadFallbackFilename: `admission_form_${completedResult.student.regNo || completedResult.student.schoolId || 'student'}.html`,
    });
    if (result.method === 'download') {
      toast.info('Direct print is unavailable on this device — downloaded printable Admission Form HTML.');
    } else if (!result.ok) {
      toast.error('Unable to start printing on this device. Please use Download A4 PDF instead.');
    }
  };

  const handleShareWhatsApp = () => {
    if (!completedResult) return;
    const s = completedResult.student;
    const normalizedCall = formatPkPhone(s.phone || '');
    const normalizedWa = formatPkPhone(s.whatsappPhone || s.phone || '');
    const totalCollected = completedResult.feeRecords.reduce((sum, f) => sum + (f.paid || 0), 0);
    const paidLine =
      totalCollected > 0
        ? `💵 *Initial Fee Paid:* Rs. ${totalCollected.toLocaleString()} (${initialFeeMode.toUpperCase()}${
            completedResult.initialVoucherNo ? ` • ${completedResult.initialVoucherNo}` : ''
          })\n`
        : '';
    const isExistingPreserved = completedResult.credentialStatus === 'existing_preserved';
    const parentPass = isExistingPreserved
      ? 'Existing Parent Login & PIN Preserved'
      : completedResult.parentAccessPassword || s.parentAccessPassword || '—';

    const msg = `*BLENDED LEARNING SCHOOL (BLS)*
*Official Admission Confirmation*
---------------------------------------
Dear Parent / Guardian,
We are pleased to confirm your child's admission at BLS School.

👤 *Student Name:* ${s.name}
🆔 *Registration No:* ${s.regNo || s.schoolId}
🏫 *Portal ID:* ${s.schoolId}
📚 *Class:* ${selectedClass ? `${selectedClass.name} (${selectedClass.section})` : 'Assigned'}
👨‍👦 *Father / Guardian:* ${s.fatherName || '—'}
📞 *Call Number:* ${normalizedCall || '—'}
💬 *WhatsApp Number:* ${normalizedWa || normalizedCall || '—'}
🔐 *Parent Portal Login:*
   • *ID:* ${s.regNo || s.schoolId}
   • *Password:* ${parentPass}
📅 *Net Monthly Tuition:* Rs. ${calculateDiscountedFee(s.monthlyFee || 0, s.discountType).toLocaleString()}
${paidLine}---------------------------------------
Welcome to the BLS School Community!`;

    void openWhatsApp({
      phone: normalizedWa || normalizedCall,
      message: msg,
      recipientName: s.name,
    });
  };

  const steps: { id: WizardStep; label: string; shortLabel: string; sub: string; icon: React.ReactNode }[] = [
    { id: 1, label: 'Profile & Photo', shortLabel: 'Profile', sub: 'Bio-data & Guardian', icon: <UserIcon className="h-3.5 w-3.5" /> },
    { id: 2, label: 'NADRA & Docs', shortLabel: 'NADRA', sub: `${docsVerifiedCount}/4 Verified`, icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: 3, label: 'Fee & Counter', shortLabel: 'Fees', sub: isProfileOnlyMode ? 'No Challan' : `Rs. ${totalInitialPayable.toLocaleString()}`, icon: <Wallet className="h-3.5 w-3.5" /> },
  ];

  const completedCollectedTotal = completedResult
    ? completedResult.feeRecords.reduce((s, f) => s + (f.paid || 0), 0)
    : 0;
  const printedByName = authUser?.name || recordedBy || 'Admissions Office';
  const printedByRole = authUser?.role || recordedByRole || 'principal';
  const receivedByName = recordedBy || authUser?.name || 'Admissions Office';
  const receivedByRole = recordedByRole || authUser?.role || 'principal';

  const handleSafeClose = () => {
    if (!isSubmitting) onClose();
  };

  const modalFooter = completedResult ? (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <Button
          type="button"
          onClick={handlePrintAdmissionForm}
          className="w-full min-h-[44px] h-auto py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-2 whitespace-normal text-center leading-tight"
        >
          <Printer className="h-4 w-4 shrink-0" />
          <span>Print Admission Form</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={handleShareWhatsApp}
          className="w-full min-h-[44px] h-auto py-2.5 px-3 rounded-xl border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300 text-xs font-bold flex items-center justify-center gap-2 whitespace-normal text-center leading-tight"
        >
          <Share2 className="h-4 w-4 shrink-0" />
          <span>Share WhatsApp Welcome</span>
        </Button>
      </div>
      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          onClick={resetForm}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 text-slate-600 dark:text-slate-300 whitespace-normal text-center leading-tight"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" />
          <span>Admit Another Student</span>
        </Button>
        <Button
          type="button"
          onClick={handleSafeClose}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2 px-5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold whitespace-normal text-center leading-tight sm:ml-auto"
        >
          Done
        </Button>
      </div>
    </div>
  ) : (
    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
      <div className="flex items-center gap-2 w-full sm:w-auto">
        <Button
          type="button"
          variant="outline"
          disabled={isSubmitting}
          onClick={handleSafeClose}
          className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold whitespace-normal text-center leading-tight"
        >
          Cancel
        </Button>
        {step > 1 && (
          <Button
            type="button"
            variant="ghost"
            disabled={isSubmitting}
            onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
            className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1 whitespace-normal text-center leading-tight"
          >
            <ArrowLeft className="h-3.5 w-3.5 shrink-0" /> Back
          </Button>
        )}
      </div>

      <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
        {step < 3 ? (
          <Button
            key="wizard-next-step-btn"
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (step === 1) {
                setStep1Touched(true);
                if (!isSection1Valid) {
                  toast.error(missingValidationMessage);
                  return;
                }
                setStep(2);
              } else {
                if (!isSection2Valid) {
                  toast.error(missingValidationMessage);
                  return;
                }
                setStep(3);
              }
            }}
            className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
          >
            <span>Next Step</span>
            <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          </Button>
        ) : (
          <Button
            key="wizard-submit-admission-btn"
            type="submit"
            form={admissionFormId}
            disabled={isSubmitting || !isFormValid}
            className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold shadow-sm flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              {isSubmitting
                ? 'Processing Admission...'
                : isProfileOnlyMode
                ? 'Add Existing Student (No Challan)'
                : collectInitialFeeNow && parsedCollected > 0
                ? `Save Admission & Receive Rs. ${parsedCollected.toLocaleString()}`
                : 'Admit Student & Create Challan'}
            </span>
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={handleSafeClose}
      title={completedResult ? 'Admission Registered Successfully!' : 'BLS Student Admission Wizard'}
      subtitle={
        completedResult
          ? completedResult.feeRecords.length === 0
            ? 'Student profile & parent link saved. No fee challan was created.'
            : 'Student record, parent link & fee ledger created.'
          : 'Profile, NADRA documents & fee setup.'
      }
      maxWidth="2xl"
      footer={modalFooter}
    >
      <div ref={contentRef} className="min-w-0">
      {completedResult ? (
        /* ==============================================================
           COMPLETION SCREEN (Ported from AdmissionSuccessDialog)
           ============================================================== */
        <div className="space-y-5">
          <div className="flex flex-col items-center text-center pt-1">
            <div className="h-14 w-14 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mb-3 border border-emerald-200 dark:border-emerald-800">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white">
              {completedResult.student.name}
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Reg No:{' '}
              <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                {completedResult.student.regNo}
              </span>{' '}
              &bull; School ID:{' '}
              <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                {completedResult.student.schoolId}
              </span>
            </p>
          </div>

          {/* Summary Card */}
          <div className="rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-3.5 sm:p-4">
            <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center">
              {completedResult.student.profilePic ? (
                <img
                  src={completedResult.student.profilePic}
                  alt={completedResult.student.name}
                  className="h-16 w-16 rounded-xl object-cover border-2 border-emerald-500 shrink-0"
                />
              ) : (
                <div className="h-16 w-16 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center font-extrabold text-xl shrink-0">
                  {completedResult.student.name.charAt(0).toUpperCase()}
                </div>
              )}

              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 gap-3 flex-1 w-full text-xs min-w-0">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Student RegNo</span>
                  <span className="font-mono tabular-nums font-extrabold text-emerald-600 dark:text-emerald-400 break-all block">
                    {completedResult.student.regNo || completedResult.regNo}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Class</span>
                  <span className="font-bold text-slate-900 dark:text-white break-words block">
                    {selectedClass ? `${selectedClass.name} (${selectedClass.section})` : 'Assigned'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Father / Guardian</span>
                  <span className="font-bold text-slate-900 dark:text-white break-words block">
                    {completedResult.student.fatherName || '—'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Call Number</span>
                  <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white break-all block">
                    {completedResult.student.phone || '—'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">WhatsApp Number</span>
                  <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-300 break-all block">
                    {completedResult.student.whatsappPhone || completedResult.student.phone || '—'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Net Monthly Fee</span>
                  <span className="font-bold tabular-nums text-emerald-600 dark:text-emerald-400 break-all block">
                    Rs.{' '}
                    {calculateDiscountedFee(
                      completedResult.student.monthlyFee || 0,
                      completedResult.student.discountType
                    ).toLocaleString()}
                  </span>
                </div>
              </div>
            </div>

            {/* Parent Portal Login Access Card */}
            <div className="mt-4 rounded-xl bg-blue-50/80 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/80 p-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold text-blue-900 dark:text-blue-200">
                    <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    <span>Parent Portal Login Access</span>
                    {completedResult.parent && (
                      <span className="ml-1 px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/60 text-[10px] font-mono text-blue-700 dark:text-blue-300">
                        {completedResult.parent.schoolId}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs min-w-0">
                    <div className="min-w-0">
                      <span className="text-slate-500 dark:text-slate-400">Login ID (Student RegNo): </span>
                      <span className="font-mono font-extrabold text-slate-900 dark:text-white break-all">
                        {completedResult.student.regNo || completedResult.regNo}
                      </span>
                    </div>
                    <div className="min-w-0">
                      {completedResult.credentialStatus === 'existing_preserved' ? (
                        <>
                          <span className="text-slate-500 dark:text-slate-400">Parent Access: </span>
                          <span className="font-semibold text-emerald-700 dark:text-emerald-300 bg-white dark:bg-slate-900 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800 break-words inline-block">
                            Existing Parent Login &amp; PIN Preserved
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="text-slate-500 dark:text-slate-400">App-Generated Password: </span>
                          <span className="font-mono font-extrabold text-emerald-700 dark:text-emerald-300 bg-white dark:bg-slate-900 px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800 break-all inline-block">
                            {completedResult.parentAccessPassword ||
                              completedResult.student.parentAccessPassword ||
                              '—'}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCopyParentCredentials}
                  className="min-h-[44px] h-11 sm:h-9 px-3 rounded-lg border-blue-300 dark:border-blue-700 bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 w-full sm:w-auto whitespace-normal text-center"
                >
                  {copiedParentAccess ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" /> Copy Login
                    </>
                  )}
                </Button>
              </div>
            </div>

            {completedResult.feeRecords.length > 0 && (
              <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-700 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-300">
                    4-Head Waterfall Fee Allocation
                    {completedResult.initialVoucherNo && (
                      <span className="ml-2 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                        [{completedResult.initialVoucherNo}]
                      </span>
                    )}
                  </span>
                  <span className="font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
                    Collected: Rs. {completedCollectedTotal.toLocaleString()}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {completedResult.feeRecords.map((fr) => (
                    <div
                      key={fr.id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 text-xs"
                    >
                      <div>
                        <span className="font-bold capitalize text-slate-800 dark:text-slate-200">
                          {fr.feeType} Fee
                        </span>
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          Paid Rs. {fr.paid.toLocaleString()} / Rs. {fr.totalFee.toLocaleString()}
                        </span>
                      </div>
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase',
                          fr.status === 'paid'
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : fr.status === 'partial'
                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        )}
                      >
                        {fr.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Printable Official Admission Form (hidden on screen, rendered for window.print) */}
          <div id="bls-admission-form-print-area" className="hidden">
            <div className="max-w-3xl mx-auto border-2 border-emerald-700 rounded-xl overflow-hidden font-sans">
              <div className="bg-blue-800 text-white p-5 flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-black tracking-tight">BLENDED LEARNING SCHOOL (BLS)</h1>
                  <p className="text-xs font-semibold tracking-wider uppercase opacity-90">
                    Official Student Admission Record &amp; Profile
                  </p>
                  <p className="text-[11px] italic opacity-80 mt-0.5">
                    Verified &amp; Authenticated by Admissions Office
                  </p>
                </div>
                <div className="text-right text-xs">
                  <div className="font-mono font-bold text-sm">{completedResult.student.regNo}</div>
                  <div className="opacity-80">Portal ID: {completedResult.student.schoolId}</div>
                </div>
              </div>

              <div className="p-6 space-y-5 text-xs">
                <div className="flex justify-between gap-6">
                  <div className="flex-1 space-y-2">
                    <h2 className="text-sm font-bold text-blue-800 border-b border-emerald-600 pb-1">
                      1. PERSONAL INFORMATION
                    </h2>
                    <div className="grid grid-cols-2 gap-y-1.5">
                      <span className="text-slate-500">Student Name:</span>
                      <span className="font-bold uppercase">{completedResult.student.name}</span>
                      <span className="text-slate-500">Father / Guardian Name:</span>
                      <span className="font-bold uppercase">{completedResult.student.fatherName || '—'}</span>
                      <span className="text-slate-500">Registration No:</span>
                      <span className="font-bold font-mono">{completedResult.student.regNo}</span>
                      <span className="text-slate-500">Class Allocated:</span>
                      <span className="font-bold">
                        {selectedClass ? `${selectedClass.name} (${selectedClass.section})` : 'Assigned'}
                      </span>
                      <span className="text-slate-500">Call Contact No:</span>
                      <span className="font-bold font-mono">{completedResult.student.phone}</span>
                      <span className="text-slate-500">WhatsApp No:</span>
                      <span className="font-bold font-mono">
                        {completedResult.student.whatsappPhone || completedResult.student.phone}
                      </span>
                      <span className="text-slate-500">Parent Portal ID / Password:</span>
                      <span className="font-bold font-mono">
                        {completedResult.student.regNo} /{' '}
                        {completedResult.credentialStatus === 'existing_preserved'
                          ? 'Existing Parent Login & PIN Preserved'
                          : completedResult.parentAccessPassword ||
                            completedResult.student.parentAccessPassword ||
                            '—'}
                      </span>
                      <span className="text-slate-500">Admission Date:</span>
                      <span className="font-bold">
                        {new Date(
                          completedResult.student.admissionDate || completedResult.student.createdAt
                        ).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <div className="w-28 h-32 border border-slate-400 bg-slate-50 flex items-center justify-center text-center text-[10px] text-slate-400 shrink-0 overflow-hidden">
                    {completedResult.student.profilePic ? (
                      <img
                        src={completedResult.student.profilePic}
                        alt="Student"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span>PASTE RECENT PHOTOGRAPH HERE</span>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <h2 className="text-sm font-bold text-blue-800 border-b border-emerald-600 pb-1">
                    2. SUPPLEMENTARY CREDENTIALS
                  </h2>
                  <div className="grid grid-cols-2 gap-y-1.5">
                    <span className="text-slate-500">Student ID / Form-B:</span>
                    <span className="font-bold font-mono">
                      {completedResult.student.bFormNumber || 'Not Provided'}
                    </span>
                    <span className="text-slate-500">Father CNIC:</span>
                    <span className="font-bold font-mono">
                      {completedResult.student.fatherCnic || 'Not Provided'}
                    </span>
                    <span className="text-slate-500">Previous School:</span>
                    <span className="font-bold">
                      {completedResult.student.previousSchoolName || 'Fresh Admission'}
                    </span>
                    <span className="text-slate-500">Address:</span>
                    <span className="font-bold">{completedResult.student.address || '—'}</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <h2 className="text-sm font-bold text-blue-800 border-b border-emerald-600 pb-1">
                    3. VERIFIED DOCUMENTS ATTACHED CHECKLIST
                  </h2>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      School Leaving Certificate:{' '}
                      <strong>
                        {completedResult.student.documents?.schoolCertAttached ? '[✓] YES' : '[ ] NO'}
                      </strong>
                    </div>
                    <div>
                      Form-B / Child ID Card:{' '}
                      <strong>
                        {completedResult.student.documents?.formBAttached ? '[✓] YES' : '[ ] NO'}
                      </strong>
                    </div>
                    <div>
                      Father CNIC Copy:{' '}
                      <strong>
                        {completedResult.student.documents?.fatherCnicAttached ? '[✓] YES' : '[ ] NO'}
                      </strong>
                    </div>
                    <div>
                      Recent Photographs:{' '}
                      <strong>
                        {completedResult.student.documents?.picsAttached ? '[✓] YES' : '[ ] NO'}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <h2 className="text-sm font-bold text-blue-800 border-b border-emerald-600 pb-1">
                    {completedResult.feeRecords.length === 0
                      ? '4. EXISTING STUDENT (DATA ENTRY) — NO INITIAL FEE / CHALLAN CHARGED'
                      : '4. ALLOCATED FEE STRUCTURE RATES'}
                  </h2>
                  <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 grid grid-cols-2 gap-y-1.5">
                    {completedResult.feeRecords.length === 0 && (
                      <>
                        <span className="text-emerald-700 font-bold">Entry Mode:</span>
                        <span className="font-bold text-emerald-700">
                          Existing Student (Data Entry) — No Initial Fee / Challan Charged
                        </span>
                      </>
                    )}
                    <span>Admission Fee (One-Time):</span>
                    <span className="font-bold">
                      Rs. {(completedResult.student.admissionFee || 0).toLocaleString()}
                    </span>
                    <span>
                      {completedResult.feeRecords.length === 0
                        ? 'Monthly Tuition Rate (Profile Only):'
                        : 'Base Monthly Tuition Fee:'}
                    </span>
                    <span className="font-bold">
                      Rs. {(completedResult.student.monthlyFee || 0).toLocaleString()}
                    </span>
                    <span>Discount / Concession Policy:</span>
                    <span className="font-bold">{completedResult.student.discountType || 'None'}</span>
                    <span>Net Monthly Tuition:</span>
                    <span className="font-bold text-emerald-700">
                      Rs.{' '}
                      {calculateDiscountedFee(
                        completedResult.student.monthlyFee || 0,
                        completedResult.student.discountType
                      ).toLocaleString()}
                    </span>
                    <span>Annual Session Charges:</span>
                    <span className="font-bold">
                      Rs. {(completedResult.student.annualCharges || 0).toLocaleString()}
                    </span>
                    <span>Other / Prospectus Charges:</span>
                    <span className="font-bold">
                      Rs. {(completedResult.student.otherCharges || 0).toLocaleString()}
                    </span>
                    <span>Initial Fee Collected at Admission:</span>
                    <span className="font-bold">
                      Rs. {completedCollectedTotal.toLocaleString()}
                      {completedResult.initialVoucherNo
                        ? ` (${completedResult.initialVoucherNo})`
                        : ''}
                    </span>
                  </div>
                </div>

                <p className="text-[10px] text-slate-500 pt-2">
                  I hereby declare that the student particulars provided above are accurate to the best of my knowledge.
                </p>

                <div className="grid grid-cols-3 gap-6 pt-8 text-center text-[10px] font-bold uppercase text-slate-600">
                  <div className="border-t border-slate-400 pt-1.5">Parent / Guardian Signature</div>
                  <div className="border-t border-slate-400 pt-1.5">Accounts Officer</div>
                  <div className="border-t border-slate-400 pt-1.5">Principal Signature &amp; Stamp</div>
                </div>

                <div className="border-t border-slate-200 pt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-600">
                  <span>
                    <strong>Printed By:</strong> {printedByName} ({printedByRole})
                  </span>
                  {completedCollectedTotal > 0 && (
                    <span>
                      <strong>Received By:</strong> {receivedByName} ({receivedByRole})
                    </span>
                  )}
                  <span className="font-mono text-slate-500">
                    Printed On: {new Date().toLocaleString()}
                  </span>
                </div>
              </div>
            </div>
          </div>

        </div>
      ) : (
        /* ==============================================================
           3-STEP SECTIONED ADMISSION FORM
           ============================================================== */
        <form id={admissionFormId} onSubmit={handleSubmit} className="space-y-4">
          {/* 3-Step Navigation Pills */}
          <div className="grid grid-cols-3 gap-1 sm:gap-3 p-1 sm:p-1.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
            {steps.map((s) => {
              const active = step === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-current={active ? 'step' : undefined}
                  onClick={() => {
                    if (s.id > 1 && step === 1 && !isSection1Valid) {
                      setStep1Touched(true);
                      toast.error(missingValidationMessage);
                      return;
                    }
                    setStep(s.id);
                  }}
                  className={cn(
                    'flex flex-col sm:flex-row items-center gap-1 sm:gap-2 px-1.5 sm:px-3 py-1.5 sm:py-2 min-h-[44px] rounded-xl text-center sm:text-left transition-all min-w-0',
                    active
                      ? 'bg-white dark:bg-slate-900 shadow-sm border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  )}
                >
                  <span
                    className={cn(
                      'h-6 w-6 rounded-lg flex items-center justify-center shrink-0 text-[11px] font-extrabold',
                      active
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                    )}
                  >
                    <span className="sm:hidden">{s.id}</span>
                    <span className="hidden sm:inline-flex">{s.icon}</span>
                  </span>
                  <div className="min-w-0 w-full">
                    <div className="text-[11px] font-bold leading-tight sm:truncate">
                      <span className="sm:hidden">{s.shortLabel}</span>
                      <span className="hidden sm:inline">{s.id}. {s.label}</span>
                    </div>
                    <div className="hidden sm:block text-[10px] tabular-nums text-slate-500 dark:text-slate-400 truncate">{s.sub}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* SECTION 1: STUDENT & GUARDIAN PROFILE + PHOTO */}
          {step === 1 && (
            <div className="space-y-4 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 bg-white dark:bg-slate-900 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <GraduationCap className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-extrabold text-slate-900 dark:text-white">
                      Student &amp; Guardian Profile
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Details, class &amp; photo
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold shrink-0">
                  Step 1 of 3
                </span>
              </div>

              {/* Hairline Squircle Photo Picker */}
              <div className="flex flex-col min-[380px]:flex-row items-start min-[380px]:items-center gap-3.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handlePhotoUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={cn(
                    'h-16 w-16 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center overflow-hidden shrink-0 transition-colors bg-white dark:bg-slate-900',
                    profilePic
                      ? 'border-emerald-500 border-solid'
                      : 'border-slate-300 dark:border-slate-600 hover:border-emerald-500'
                  )}
                >
                  {profilePic ? (
                    <img src={profilePic} alt="Student Preview" className="h-full w-full object-cover" />
                  ) : (
                    <>
                      <Camera className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-[9px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">Photo</span>
                    </>
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white">
                    {profilePic ? 'Passport Photo Attached ✓' : 'Student Photograph (Optional)'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Upload passport photo (PNG, JPEG, WebP).
                  </p>
                  {profilePic && (
                    <button
                      type="button"
                      onClick={() => setProfilePic('')}
                      className="mt-1.5 min-h-[44px] px-2.5 -ml-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs font-bold text-rose-600 dark:text-rose-400 hover:text-rose-500 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                    >
                      <X className="h-3.5 w-3.5 shrink-0" /> Remove Photo
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Registration No *
                    </label>
                    {regNo !== autoRegNo && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsRegNoCustom(false);
                          setRegNo(autoRegNo);
                        }}
                        className="min-h-[44px] px-2 rounded-lg text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                      >
                        <RotateCcw className="h-3 w-3 shrink-0" /> Auto ({autoRegNo})
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={regNo}
                    onChange={(e) => {
                      setRegNo(e.target.value);
                      setIsRegNoCustom(true);
                    }}
                    placeholder={autoRegNo}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Admission Date
                  </label>
                  <input
                    type="date"
                    max={todayYmd}
                    value={admissionDate}
                    onChange={(e) => setAdmissionDate(e.target.value)}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Student Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => setStep1Touched(true)}
                    placeholder="e.g. Muhammad Hamza"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Father / Guardian Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={fatherName}
                    onChange={(e) => setFatherName(e.target.value)}
                    onBlur={() => setStep1Touched(true)}
                    placeholder="e.g. Tariq Mahmood"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Classroom / Grade Level *
                  </label>
                  <select
                    value={classId}
                    onChange={(e) => setClassId(e.target.value)}
                    className={cn(
                      'w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border px-3 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500',
                      isCapacityBlocked ? 'border-rose-400 dark:border-rose-700' : 'border-slate-200 dark:border-slate-700'
                    )}
                  >
                    <option value="">Select Classroom</option>
                    {classes.map((c) => {
                      const count = classEnrollmentCounts.get(c.id) || 0;
                      const capLabel = c.maxStudents > 0 ? ` — ${count}/${c.maxStudents}${count >= c.maxStudents ? ' FULL' : ''}` : '';
                      return (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.section}){capLabel}
                        </option>
                      );
                    })}
                  </select>
                  {isClassAtCapacity && selectedClass && (
                    <div className="mt-2 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-2.5 space-y-1.5 text-[11px] text-rose-800 dark:text-rose-200">
                      <p className="font-bold flex items-center gap-1.5">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        Class Capacity Reached ({selectedClassEnrolledCount}/{selectedClassMaxStudents})
                      </p>
                      {canOverrideClassCapacity ? (
                        <label className="flex items-center gap-2 cursor-pointer font-semibold">
                          <input
                            type="checkbox"
                            checked={confirmCapacityOverride}
                            onChange={(e) => setConfirmCapacityOverride(e.target.checked)}
                            className="h-4 w-4 rounded border-rose-400 text-rose-600 focus:ring-rose-500"
                          />
                          <span>Admin override: admit beyond class capacity</span>
                        </label>
                      ) : (
                        <p>Select another class with available seats or ask Principal/Admin to override capacity.</p>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date of Birth (Optional)
                  </label>
                  <input
                    type="date"
                    max={todayYmd}
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    className={cn(
                      'w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500',
                      !isDobFormatValid
                        ? 'border-rose-400 dark:border-rose-700'
                        : dobAgeWarning
                          ? 'border-amber-400 dark:border-amber-700'
                          : 'border-slate-200 dark:border-slate-700'
                    )}
                  />
                  {!isDobFormatValid && (
                    <p className="mt-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                      Date of Birth cannot be in the future.
                    </p>
                  )}
                  {isDobFormatValid && dobAgeWarning && (
                    <p className="mt-1 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      {dobAgeWarning}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                      <Phone className="h-3 w-3 text-slate-500 dark:text-slate-400" />
                      Call Phone Number *
                    </label>
                    {isPkMobile && (
                      <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">✓ Valid PK Mobile</span>
                    )}
                  </div>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => {
                      const formatted = formatPkPhoneInput(e.target.value);
                      setPhone(formatted);
                      if (sameAsCallPhone) {
                        setWhatsappPhone(formatted);
                      }
                    }}
                    onBlur={() => {
                      setStep1Touched(true);
                      const normalized = formatPkPhone(phone);
                      if (normalized && normalized !== phone) {
                        setPhone(normalized);
                      }
                      if (sameAsCallPhone) {
                        setWhatsappPhone(normalized || phone);
                      }
                    }}
                    placeholder="+923001234567"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                      <MessageCircle className="h-3 w-3 text-emerald-600" />
                      WhatsApp Number
                    </label>
                    <label className="min-h-[44px] px-1 inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={sameAsCallPhone}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSameAsCallPhone(checked);
                          if (checked) {
                            setWhatsappPhone(formatPkPhone(phone) || phone);
                          }
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>Same as Call Number</span>
                    </label>
                  </div>
                  <input
                    type="tel"
                    disabled={sameAsCallPhone}
                    value={sameAsCallPhone ? phone : whatsappPhone}
                    onChange={(e) => setWhatsappPhone(formatPkPhoneInput(e.target.value))}
                    onBlur={() => {
                      if (!sameAsCallPhone && whatsappPhone.trim()) {
                        const normalized = formatPkPhone(whatsappPhone);
                        if (normalized && normalized !== whatsappPhone) {
                          setWhatsappPhone(normalized);
                        }
                      }
                    }}
                    placeholder="+923001234567"
                    className={cn(
                      'w-full min-h-[44px] h-11 rounded-xl border px-3 text-base sm:text-xs font-mono focus:ring-2 focus:ring-emerald-500',
                      sameAsCallPhone
                        ? 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800 text-slate-600 dark:text-slate-300 cursor-not-allowed'
                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white'
                    )}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Email Address (Optional)
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="parent@blsschool.edu.pk"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Previous School (Optional)
                  </label>
                  <input
                    type="text"
                    value={previousSchoolName}
                    onChange={(e) => setPreviousSchoolName(e.target.value)}
                    placeholder="Fresh Admission or School Name"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Residential Address (Optional)
                    </label>
                    <input
                      type="text"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="Mohalla / Street / Tehsil"
                      className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      4-Digit PIN (Optional)
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="e.g. 4829"
                      className={cn(
                        'w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border px-3 text-base sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500',
                        !isPinValid ? 'border-rose-400' : 'border-slate-200 dark:border-slate-700'
                      )}
                    />
                    {!isPinValid && pinValidation.reason && (
                      <p className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 mt-1">
                        {pinValidation.reason}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {renderDuplicateAdmissionBanner()}
              {renderFamilyGraphBanner()}

              <label className="min-h-[44px] flex items-center gap-2.5 p-3 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createParentAccount}
                  onChange={(e) => setCreateParentAccount(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                />
                <div className="text-xs min-w-0">
                  <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                    Auto-Create / Link Parent Portal Account
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Links to an existing guardian by phone or creates a new login.
                  </span>
                </div>
              </label>
            </div>
          )}

          {/* SECTION 2: NADRA & VERIFIED DOCUMENT CHECKLIST */}
          {step === 2 && (
            <div className="space-y-4 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 bg-white dark:bg-slate-900 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                    <ShieldCheck className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-extrabold text-slate-900 dark:text-white">
                      NADRA &amp; Document Checklist
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Form-B, CNIC &amp; file verification
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 text-[10px] font-bold shrink-0">
                  Step 2 of 3
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Student B-Form / NADRA ID # <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={bFormNumber}
                    onChange={(e) => setBFormNumber(formatCnicDigits(e.target.value))}
                    placeholder="XXXXX-XXXXXXX-X"
                    className={cn(
                      'w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border px-3 text-base sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500',
                      !isBFormValid
                        ? 'border-rose-300 dark:border-rose-700'
                        : 'border-slate-200 dark:border-slate-700'
                    )}
                  />
                  {!isBFormValid && (
                    <p className="mt-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                      Required — enter exact 13 digits (e.g. 38301-1234567-1).
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Father CNIC #
                  </label>
                  <input
                    type="text"
                    value={fatherCnic}
                    onChange={(e) => setFatherCnic(formatCnicDigits(e.target.value))}
                    placeholder="XXXXX-XXXXXXX-X"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {renderDuplicateAdmissionBanner()}
              {renderFamilyGraphBanner()}

              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                    Verified Attachments at Admission
                  </span>
                  <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                    {docsVerifiedCount} of 4 Checked
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(
                    [
                      {
                        key: 'schoolCertAttached',
                        label: 'School Leaving Certificate',
                        desc: 'SLC / Transfer certificate',
                      },
                      {
                        key: 'formBAttached',
                        label: 'Child Form-B / ID Card',
                        desc: 'NADRA B-Form copy',
                      },
                      {
                        key: 'fatherCnicAttached',
                        label: 'Father CNIC Copy',
                        desc: 'Front & back copy',
                      },
                      {
                        key: 'picsAttached',
                        label: 'Passport Photos (2)',
                        desc: 'Recent photographs',
                      },
                    ] as const
                  ).map((item) => {
                    const checked = documents[item.key];
                    return (
                      <label
                        key={item.key}
                        className={cn(
                          'min-h-[44px] flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors',
                          checked
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800'
                            : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setDocuments((prev) => ({
                              ...prev,
                              [item.key]: e.target.checked,
                            }))
                          }
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                        />
                        <div className="text-xs min-w-0">
                          <span className="font-bold text-slate-900 dark:text-white block">
                            {item.label}
                          </span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">{item.desc}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* SECTION 3: FEE STRUCTURE, SMART DISCOUNT & INSTANT COUNTER COLLECTION */}
          {step === 3 && (
            <div className="space-y-4 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 sm:p-4 bg-white dark:bg-slate-900 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-7 w-7 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <Wallet className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-extrabold text-slate-900 dark:text-white">
                      Fee Package &amp; Counter Receipt
                    </h4>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Admission &rarr; Tuition &rarr; Annual &rarr; Other
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold shrink-0">
                  Step 3 of 3
                </span>
              </div>

              {/* Entry Mode Toggle: Existing Student (Data Entry) vs New Admission (Fresh Student) */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/40 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    Enrollment Type
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold">
                    Billing Cycle: {effectiveEntryCycleLabel}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectAdmissionEntryMode('existing')}
                    className={cn(
                      'min-h-[44px] rounded-xl border px-3 py-2 text-left transition-all cursor-pointer',
                      admissionEntryMode === 'existing'
                        ? 'bg-white dark:bg-slate-900 border-emerald-500 ring-2 ring-emerald-500/20 text-slate-900 dark:text-white'
                        : 'bg-transparent border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-white/60 dark:hover:bg-slate-800/60'
                    )}
                  >
                    <p className="text-xs font-extrabold">Existing Student (Data Only)</p>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      Student only • No fee, challan or expense
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectAdmissionEntryMode('new')}
                    className={cn(
                      'min-h-[44px] rounded-xl border px-3 py-2 text-left transition-all cursor-pointer',
                      admissionEntryMode === 'new'
                        ? 'bg-white dark:bg-slate-900 border-emerald-500 ring-2 ring-emerald-500/20 text-slate-900 dark:text-white'
                        : 'bg-transparent border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-white/60 dark:hover:bg-slate-800/60'
                    )}
                  >
                    <p className="text-xs font-extrabold">New Admission (Fresh Student)</p>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      Admission + Annual + Monthly fee &amp; challan
                    </p>
                  </button>
                </div>
                {admissionEntryMode === 'existing' && (
                  <div className="space-y-2 pt-1">
                    {isProfileOnlyMode && (
                      <div className="flex items-start gap-2 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        <p className="min-w-0 leading-snug">
                          <strong>Data Entry Only:</strong> Only the student profile (and optional parent link) will be saved. <strong>NO fee challan, charge, or expense</strong> will be generated now.
                        </p>
                      </div>
                    )}
                    <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer min-h-[36px]">
                      <input
                        type="checkbox"
                        checked={!skipInitialMonthlyChallan}
                        onChange={(e) => {
                          const shouldGenerateChallan = e.target.checked;
                          setSkipInitialMonthlyChallan(!shouldGenerateChallan);
                          if (!shouldGenerateChallan) {
                            setCollectInitialFeeNow(false);
                            setInitialFeeCollected('');
                          }
                        }}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>
                        Also generate {effectiveEntryCycleLabel} monthly challan now (optional)
                      </span>
                    </label>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 min-[380px]:grid-cols-2 md:grid-cols-4 gap-3">
                <div className="flex flex-col justify-between min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {isProfileOnlyMode ? 'Monthly Tuition Rate (Profile Only)' : 'Monthly Fee (Rs.) *'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    required={!isProfileOnlyMode}
                    value={monthlyFee}
                    onChange={(e) => {
                      touchedFeeFieldsRef.current.monthlyFee = true;
                      setMonthlyFee(e.target.value);
                    }}
                    placeholder={isProfileOnlyMode ? '0' : '3000'}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="flex flex-col justify-between min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Admission Fee (Rs.)
                  </label>
                  <input
                    type="number"
                    min={0}
                    disabled={admissionEntryMode === 'existing'}
                    value={admissionEntryMode === 'existing' ? '0' : admissionFee}
                    onChange={(e) => {
                      touchedFeeFieldsRef.current.admissionFee = true;
                      setAdmissionFee(e.target.value);
                    }}
                    placeholder="2000"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>

                <div className="flex flex-col justify-between min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Annual Charges (Rs. • Once/Year)
                  </label>
                  <input
                    type="number"
                    min={0}
                    disabled={admissionEntryMode === 'existing'}
                    value={admissionEntryMode === 'existing' ? '0' : annualCharges}
                    onChange={(e) => {
                      touchedFeeFieldsRef.current.annualCharges = true;
                      setAnnualCharges(e.target.value);
                    }}
                    placeholder="0"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>

                <div className="flex flex-col justify-between min-w-0">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Other Charges (Rs. • One-Time)
                  </label>
                  <input
                    type="number"
                    min={0}
                    disabled={admissionEntryMode === 'existing'}
                    value={admissionEntryMode === 'existing' ? '0' : otherCharges}
                    onChange={(e) => {
                      touchedFeeFieldsRef.current.otherCharges = true;
                      setOtherCharges(e.target.value);
                    }}
                    placeholder="0"
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Concession / Discount Policy
                </label>
                <select
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as DiscountPolicyType)}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                >
                  {DISCOUNT_POLICIES.map((policy) => (
                    <option key={policy} value={policy}>
                      {policy}
                    </option>
                  ))}
                </select>
              </div>

              {/* Live Smart Fee Package Breakdown Card */}
              <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/80 p-3.5 space-y-1.5 text-xs">
                <div className="font-extrabold text-slate-900 dark:text-white pb-1 border-b border-emerald-200/70 dark:border-emerald-800/60">
                  Allocated Fee Package Breakdown
                </div>

                <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-300">
                  <span>Base Monthly Tuition:</span>
                  <span className="font-semibold tabular-nums shrink-0">Rs. {parsedMonthly.toLocaleString()}</span>
                </div>

                {monthlyConcessionAmount > 0 && (
                  <>
                    <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-emerald-700 dark:text-emerald-400 font-semibold">
                      <span>Monthly Concession ({discountType}):</span>
                      <span className="tabular-nums shrink-0">-Rs. {monthlyConcessionAmount.toLocaleString()}</span>
                    </div>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400">
                      Applies to monthly tuition only.
                    </p>
                  </>
                )}

                <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 font-bold text-emerald-700 dark:text-emerald-400">
                  <span>Discounted Monthly Fee (Recurring):</span>
                  <span className="tabular-nums shrink-0">Rs. {discountedMonthlyFee.toLocaleString()} / month</span>
                </div>

                {parsedAdmission > 0 && (
                  <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-300">
                    <span>Admission Fee (One-Time):</span>
                    <span className="font-semibold tabular-nums shrink-0">Rs. {parsedAdmission.toLocaleString()}</span>
                  </div>
                )}

                {parsedAnnual > 0 && (
                  <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-300">
                    <span>Annual Session Charges:</span>
                    <span className="font-semibold tabular-nums shrink-0">Rs. {parsedAnnual.toLocaleString()}</span>
                  </div>
                )}

                {parsedOther > 0 && (
                  <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-slate-600 dark:text-slate-300">
                    <span>Other / Prospectus Charges:</span>
                    <span className="font-semibold tabular-nums shrink-0">Rs. {parsedOther.toLocaleString()}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-2 border-t border-emerald-200 dark:border-emerald-800">
                  <div className="min-w-0">
                    <span className="font-extrabold text-slate-900 dark:text-white block">
                      {isProfileOnlyMode
                        ? `Initial Voucher Skipped (${effectiveEntryCycleLabel}):`
                        : `Total Initial Payable (${effectiveEntryCycleLabel}):`}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 break-words">
                      {isProfileOnlyMode
                        ? 'Profile saved only — bill later in Bulk Challans.'
                        : convertNumberToWords(totalInitialPayable)}
                    </span>
                  </div>
                  <span className="text-base font-black tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                    Rs. {totalInitialPayable.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Collect Initial Fee Now Toggle */}
              {!isProfileOnlyMode && (
              <div
                className={cn(
                  'rounded-xl border p-3.5 space-y-3 transition-colors',
                  collectInitialFeeNow
                    ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-800'
                    : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
                )}
              >
                <div className="flex items-center justify-between gap-3 min-h-[44px]">
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                      Collect Initial Fee Now?
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Receive payment now across all 4 fee heads.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={collectInitialFeeNow}
                    aria-label="Collect Initial Fee Now"
                    onClick={() => {
                      const next = !collectInitialFeeNow;
                      setCollectInitialFeeNow(next);
                      if (next && (!initialFeeCollected || initialFeeCollected === '0')) {
                        setInitialFeeCollected(String(Math.round(totalInitialPayable)));
                      }
                    }}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center shrink-0 cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    <span
                      className={cn(
                        'relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors',
                        collectInitialFeeNow ? 'bg-emerald-600' : 'bg-slate-300 dark:bg-slate-600'
                      )}
                    >
                      <span
                        className={cn(
                          'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform',
                          collectInitialFeeNow ? 'translate-x-5' : 'translate-x-0'
                        )}
                      />
                    </span>
                  </button>
                </div>

                {collectInitialFeeNow && (
                  <div className="space-y-3 pt-2 border-t border-emerald-200/70 dark:border-emerald-800/60">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Amount Received at Counter (Rs.) *
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={initialFeeCollected}
                          onChange={(e) => setInitialFeeCollected(e.target.value)}
                          placeholder={String(totalInitialPayable)}
                          className="w-full min-h-[44px] h-11 rounded-xl bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 px-3 text-base sm:text-xs font-extrabold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          Wallet / Payment Mode
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setInitialFeeMode('cash')}
                            className={cn(
                              'min-h-[44px] h-11 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all',
                              initialFeeMode === 'cash'
                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                            )}
                          >
                            <Banknote className="h-3.5 w-3.5 shrink-0" /> Cash Box
                          </button>
                          <button
                            type="button"
                            onClick={() => setInitialFeeMode('bank')}
                            className={cn(
                              'min-h-[44px] h-11 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all',
                              initialFeeMode === 'bank'
                                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                            )}
                          >
                            <Building2 className="h-3.5 w-3.5 shrink-0" /> Bank
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Live Waterfall Allocation Preview */}
                    <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                      {[
                        { label: '1. Admission', data: waterfallPreview.admission },
                        { label: '2. 1st Month', data: waterfallPreview.monthly },
                        { label: '3. Annual', data: waterfallPreview.annual },
                        { label: '4. Other', data: waterfallPreview.other },
                      ].map((item) => (
                        <div
                          key={item.label}
                          className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 min-w-0 break-words"
                        >
                          <div className="font-bold text-slate-700 dark:text-slate-300">{item.label}</div>
                          <div className="text-[10px] tabular-nums text-slate-500 dark:text-slate-400 break-words">
                            Rs. {item.data.paid.toLocaleString()} / {item.data.due.toLocaleString()}
                          </div>
                        </div>
                      ))}
                    </div>

                    {waterfallPreview.excess > 0 && (
                      <div className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] font-semibold text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2 min-w-0">
                        <span className="min-w-0 break-words">Advance / Excess Beyond Initial Package:</span>
                        <span className="font-mono tabular-nums font-extrabold shrink-0">Rs. {waterfallPreview.excess.toLocaleString()}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
              )}
            </div>
          )}

          {/* Validation Helper Banner */}
          {!isFormValid && (step === 3 || (step === 1 && step1Touched && !isSection1Valid)) && (
            <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-medium min-w-0">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{missingValidationMessage}</span>
            </div>
          )}
        </form>
      )}
      </div>
    </AppModal>
  );
}
