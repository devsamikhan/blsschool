/**
 * agentRegistry.ts
 * ============================================================
 * 32 SPECIALIZED AI AGENTS WITH EXPLICIT LIMITATIONS & GUARDRAILS
 * Divided into 6 Institutional Governance Clusters:
 *   A. Finance, Treasury & Audit (FIN-01..06)
 *   B. Academic, Homework & Pedagogy (ACA-01..06)
 *   C. Admissions, Parent & Communication (COM-01..05)
 *   D. SaaS Multi-Tenancy, Onboarding & Billing (SAAS-01..05)
 *   E. Distributed Mesh, Sync & Resilience (NET-01..05)
 *   F. Zero-Trust Security, RBAC & Compliance (SEC-01..05)
 * ============================================================
 */

import { UserRole } from '@/types';

export type AgentCluster = 'finance' | 'academic' | 'communication' | 'saas' | 'network' | 'security';

export interface AgentLimitations {
  canMutateFinance: false; // Hard invariant: NO AI agent may mutate monetary ledgers
  canDeleteData: false; // Hard invariant: NO AI agent may permanently delete records
  requiresHumanApproval: boolean;
  piiMaskingRequired: true; // Hard invariant: CNIC & mobile numbers masked before any cloud dispatch
  allowedRoles: UserRole[];
  allowedResources: string[];
  forbiddenActions: string[];
  rateLimitPerMinute: number;
  maxOutputTokens: number;
}

export interface AgentDefinition {
  id: string;
  name: string;
  cluster: AgentCluster;
  description: string;
  offlineCapable: boolean;
  limitations: AgentLimitations;
}

export const AI_AGENT_REGISTRY: AgentDefinition[] = [
  // ── CLUSTER A: FINANCE, TREASURY & AUDIT (6) ────────────────────────────
  {
    id: 'FIN-01',
    name: 'Fee & Discount Calculator Agent',
    cluster: 'finance',
    description: 'Computes policy-compliant fee concessions and sibling discounts deterministically.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'accountant'],
      allowedResources: ['users', 'feeRecords'],
      forbiddenActions: ['invent_custom_discount', 'override_owner_discount', 'create_fee_transaction'],
      rateLimitPerMinute: 30,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'FIN-02',
    name: 'Arrears & Defaulter Profiler Agent',
    cluster: 'finance',
    description: 'Scans up to 12 months of fee history to rank overdue balances and multi-month arrears.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'accountant'],
      allowedResources: ['users', 'feeRecords'],
      forbiddenActions: ['strike_off_student', 'impose_arbitrary_fine', 'send_unapproved_notice'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 1024,
    },
  },
  {
    id: 'FIN-03',
    name: 'Dual-Wallet & Contra Auditor Agent',
    cluster: 'finance',
    description: 'Verifies Cash + Bank = Net Balance invariants and checks paired contra transfers.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'accountant'],
      allowedResources: ['feeRecords', 'expenses'],
      forbiddenActions: ['create_contra_transfer', 'unlink_paired_voucher', 'modify_ledger_amount'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'FIN-04',
    name: 'Daily Closing Assistant Agent',
    cluster: 'finance',
    description: 'Prepares pre-closing cash/bank reconciliation checklists before human sign-off.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'accountant'],
      allowedResources: ['feeRecords', 'expenses', 'dailyClosings'],
      forbiddenActions: ['close_daily_business', 'reopen_closed_day', 'alter_opening_balance'],
      rateLimitPerMinute: 15,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'FIN-05',
    name: 'Payroll & Salary Compliance Agent',
    cluster: 'finance',
    description: 'Prepares monthly teacher salary drafts based on configured monthlySalary and attendance.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'accountant'],
      allowedResources: ['users', 'expenses', 'attendance'],
      forbiddenActions: ['disburse_salary', 'edit_teacher_salary', 'delete_payroll_voucher'],
      rateLimitPerMinute: 15,
      maxOutputTokens: 1024,
    },
  },
  {
    id: 'FIN-06',
    name: 'Revenue Leakage Sentinel Agent',
    cluster: 'finance',
    description: 'Detects soft-deleted financial records, receipt numbering gaps, and unusual voids.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['feeRecords', 'expenses', 'activityLogs'],
      forbiddenActions: ['restore_deleted_record', 'suspend_staff_user', 'purge_audit_trail'],
      rateLimitPerMinute: 10,
      maxOutputTokens: 1024,
    },
  },

  // ── CLUSTER B: ACADEMIC, HOMEWORK & PEDAGOGY (6) ────────────────────────
  {
    id: 'ACA-01',
    name: 'Homework Assignment Architect Agent',
    cluster: 'academic',
    description: 'Assists teachers in drafting grade-appropriate homework prompts and marking rubrics.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher'],
      allowedResources: ['classes', 'homework'],
      forbiddenActions: ['publish_homework_without_teacher', 'change_due_date_autonomously'],
      rateLimitPerMinute: 25,
      maxOutputTokens: 1024,
    },
  },
  {
    id: 'ACA-02',
    name: 'Submission Pre-Screen & OCR Agent',
    cluster: 'academic',
    description: 'Summarizes student written answers and attachment completeness for teacher review.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher'],
      allowedResources: ['homework', 'submissions'],
      forbiddenActions: ['finalize_student_marks', 'set_submission_checked', 'return_without_teacher'],
      rateLimitPerMinute: 30,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'ACA-03',
    name: 'Constructive Feedback Assistant Agent',
    cluster: 'academic',
    description: 'Suggests encouraging, rubric-aligned feedback phrases for teacher grading desks.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['teacher', 'principal'],
      allowedResources: ['submissions'],
      forbiddenActions: ['send_feedback_directly', 'modify_awarded_marks'],
      rateLimitPerMinute: 30,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'ACA-04',
    name: 'Attendance & Truancy Monitor Agent',
    cluster: 'academic',
    description: 'Flags students with 3+ consecutive absences or falling below 75% attendance.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher'],
      allowedResources: ['attendance', 'users'],
      forbiddenActions: ['mark_attendance_present', 'alter_attendance_history'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'ACA-05',
    name: 'Exam Analytics & Curve Advisor Agent',
    cluster: 'academic',
    description: 'Computes subject distributions, class averages, and weak-topic summaries.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher'],
      allowedResources: ['examResults', 'classes'],
      forbiddenActions: ['modify_exam_marks', 'expose_peer_ranks_to_students'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 1024,
    },
  },
  {
    id: 'ACA-06',
    name: 'Promotion & Rollover Readiness Agent',
    cluster: 'academic',
    description: 'Validates pass standing and pending fee clearance before annual class promotion.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['users', 'classes', 'examResults', 'feeRecords'],
      forbiddenActions: ['execute_bulk_promotion', 'apply_annual_charges_rollover'],
      rateLimitPerMinute: 10,
      maxOutputTokens: 1024,
    },
  },

  // ── CLUSTER C: ADMISSIONS, PARENT & COMMUNICATION (5) ───────────────────
  {
    id: 'COM-01',
    name: 'WhatsApp Reminder Composer Agent',
    cluster: 'communication',
    description: 'Generates polite bilingual fee reminders with exact due amounts for manual dispatch.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'accountant', 'principal'],
      allowedResources: ['users', 'feeRecords'],
      forbiddenActions: ['auto_blast_whatsapp', 'exceed_1_reminder_per_7_days'],
      rateLimitPerMinute: 15,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'COM-02',
    name: 'Admission Checklist Verifier Agent',
    cluster: 'communication',
    description: 'Verifies completeness of Form-B, Father CNIC, School Leaving Cert, and Photos.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['users', 'admissions'],
      forbiddenActions: ['approve_admission_application', 'mint_student_school_id'],
      rateLimitPerMinute: 25,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'COM-03',
    name: 'Parent Progress Digest Agent',
    cluster: 'communication',
    description: 'Summarizes linked child homework, marks, attendance, and dues for parents.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['parent', 'admin', 'principal'],
      allowedResources: ['homework', 'submissions', 'attendance', 'feeRecords'],
      forbiddenActions: ['read_unlinked_student_data', 'modify_child_records'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'COM-04',
    name: 'Circular & Announcement Editor Agent',
    cluster: 'communication',
    description: 'Refines and formats school notices in clean Urdu and English before publishing.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher'],
      allowedResources: ['announcements'],
      forbiddenActions: ['broadcast_urgent_alert_unapproved', 'delete_official_notice'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'COM-05',
    name: 'Messenger Triage & Voice Summarizer Agent',
    cluster: 'communication',
    description: 'Creates concise action summaries from institutional chat channels.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher', 'accountant', 'parent', 'student'],
      allowedResources: ['messages'],
      forbiddenActions: ['impersonate_sender', 'read_unauthorized_private_dm'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 512,
    },
  },

  // ── CLUSTER D: SAAS MULTI-TENANCY, ONBOARDING & BILLING (5) ─────────────
  {
    id: 'SAAS-01',
    name: 'Tenant Provisioning Agent',
    cluster: 'saas',
    description: 'Validates new campus tenant configurations and isolates schoolId namespaces.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['node_metadata'],
      forbiddenActions: ['read_cross_tenant_data', 'bypass_tenant_isolation'],
      rateLimitPerMinute: 5,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'SAAS-02',
    name: 'Subscription & Quota Enforcer Agent',
    cluster: 'saas',
    description: 'Tracks active student/peer/AI counts against SaaS plan limits with graceful degradation.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['users', 'node_metadata'],
      forbiddenActions: ['delete_tenant_data_on_expiry', 'lock_offline_lan_mode'],
      rateLimitPerMinute: 30,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'SAAS-03',
    name: 'Legacy CSV/Excel Migration Agent',
    cluster: 'saas',
    description: 'Validates and normalizes external spreadsheet rows into dry-run import previews.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['users', 'classes'],
      forbiddenActions: ['commit_bulk_import_without_dry_run', 'overwrite_existing_ADM001'],
      rateLimitPerMinute: 10,
      maxOutputTokens: 1024,
    },
  },
  {
    id: 'SAAS-04',
    name: 'Tenant Health & Adoption Telemetry Agent',
    cluster: 'saas',
    description: 'Computes anonymized campus module adoption and stability KPIs.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['activityLogs'],
      forbiddenActions: ['export_raw_cnic_or_phone', 'collect_student_names_for_telemetry'],
      rateLimitPerMinute: 15,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'SAAS-05',
    name: 'OTA Update & Rollback Watchdog Agent',
    cluster: 'saas',
    description: 'Checks release integrity and prevents unsafe restarts during active fee collection.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['dailyClosings'],
      forbiddenActions: ['force_reboot_during_open_cash_day', 'install_unsigned_binary'],
      rateLimitPerMinute: 10,
      maxOutputTokens: 512,
    },
  },

  // ── CLUSTER E: DISTRIBUTED MESH, SYNC & RESILIENCE (5) ──────────────────
  {
    id: 'NET-01',
    name: 'LAN Discovery & Firewall Diagnostics Agent',
    cluster: 'network',
    description: 'Inspects UDP Port 53530 peer heartbeats and suggests Windows Private Network fixes.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher', 'accountant'],
      allowedResources: ['network_topology'],
      forbiddenActions: ['modify_os_firewall_silently', 'open_unwhitelisted_ports'],
      rateLimitPerMinute: 30,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'NET-02',
    name: 'Lamport CRDT Conflict Arbiter Agent',
    cluster: 'network',
    description: 'Analyzes concurrent multi-node edits and escalates financial conflicts to Admin.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['sync_changelog'],
      forbiddenActions: ['auto_overwrite_conflicting_transaction', 'discard_pending_delta'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 768,
    },
  },
  {
    id: 'NET-03',
    name: 'Offline Outbox & Delta Compressor Agent',
    cluster: 'network',
    description: 'Monitors pending sync_changelog queue depth and enforces 1 MB batch safety limits.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'accountant', 'teacher'],
      allowedResources: ['sync_changelog'],
      forbiddenActions: ['drop_unsynced_mutations', 'exceed_1mb_batch_payload'],
      rateLimitPerMinute: 30,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'NET-04',
    name: 'Supabase & Firebase Cloud Sync Agent',
    cluster: 'network',
    description: 'Validates hybrid Supabase & Firebase cloud connectivity while keeping secrets masked.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['cloud_sync_status'],
      forbiddenActions: ['log_plaintext_firebase_secret', 'expose_cloud_credentials_to_students'],
      rateLimitPerMinute: 15,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'NET-05',
    name: 'Snapshot Backup & Recovery Agent',
    cluster: 'network',
    description: 'Verifies backup freshness before daily closing and bulk promotions.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'accountant'],
      allowedResources: ['dailyClosings'],
      forbiddenActions: ['delete_last_7_backups', 'overwrite_db_without_pre_restore_snapshot'],
      rateLimitPerMinute: 10,
      maxOutputTokens: 512,
    },
  },

  // ── CLUSTER F: ZERO-TRUST SECURITY, RBAC & COMPLIANCE (5) ───────────────
  {
    id: 'SEC-01',
    name: 'Ed25519 Token & Device Gate Agent',
    cluster: 'security',
    description: 'Audits cryptographic device token validity, expirations, and role alignment.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['node_metadata', 'users'],
      forbiddenActions: ['mint_admin_token_autonomously', 'bypass_ed25519_verification'],
      rateLimitPerMinute: 15,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'SEC-02',
    name: 'RBAC & Route Guard Enforcer Agent',
    cluster: 'security',
    description: 'Audits 6-role permission boundaries and verifies Root Admin immutability.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: true,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['users', 'activityLogs'],
      forbiddenActions: ['disable_root_admin_delete_guard', 'escalate_user_role_autonomously'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 512,
    },
  },
  {
    id: 'SEC-03',
    name: 'Immutable Audit & Forensics Agent',
    cluster: 'security',
    description: 'Reviews append-only security and financial trail entries for compliance.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal'],
      allowedResources: ['activityLogs'],
      forbiddenActions: ['edit_audit_entry', 'truncate_activity_logs'],
      rateLimitPerMinute: 20,
      maxOutputTokens: 1024,
    },
  },
  {
    id: 'SEC-04',
    name: 'PII & CNIC Redaction Guard Agent',
    cluster: 'security',
    description: 'Sanitizes 13-digit CNICs, phone numbers, and secrets on every outbound AI call.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin', 'principal', 'teacher', 'accountant', 'parent', 'student'],
      allowedResources: ['outbound_prompts'],
      forbiddenActions: ['allow_unmasked_cnic_outbound', 'disable_redaction_filter'],
      rateLimitPerMinute: 120,
      maxOutputTokens: 256,
    },
  },
  {
    id: 'SEC-05',
    name: 'Meta-Supervisor & Circuit-Breaker Agent',
    cluster: 'security',
    description: 'Monitors all 31 sibling agents for rate-limit spikes, policy breaches, or errors.',
    offlineCapable: true,
    limitations: {
      canMutateFinance: false,
      canDeleteData: false,
      requiresHumanApproval: false,
      piiMaskingRequired: true,
      allowedRoles: ['admin'],
      allowedResources: ['agent_telemetry'],
      forbiddenActions: ['execute_business_mutations', 'bypass_circuit_breaker'],
      rateLimitPerMinute: 60,
      maxOutputTokens: 512,
    },
  },
];

export type SchoolAgentSpec = AgentDefinition;

const AGENT_INDEX = new Map<string, AgentDefinition>();

// Freeze registry definitions and limitations at module load to enforce runtime immutability.
for (const agent of AI_AGENT_REGISTRY) {
  Object.freeze(agent.limitations.allowedRoles);
  Object.freeze(agent.limitations.allowedResources);
  Object.freeze(agent.limitations.forbiddenActions);
  Object.freeze(agent.limitations);
  Object.freeze(agent);
  AGENT_INDEX.set(agent.id, agent);
}
Object.freeze(AI_AGENT_REGISTRY);

export function hasValidAgentInvariants(agent: AgentDefinition): boolean {
  return (
    agent.limitations.canMutateFinance === false &&
    agent.limitations.canDeleteData === false &&
    agent.limitations.piiMaskingRequired === true &&
    Number.isFinite(agent.limitations.rateLimitPerMinute) &&
    agent.limitations.rateLimitPerMinute > 0 &&
    Number.isFinite(agent.limitations.maxOutputTokens) &&
    agent.limitations.maxOutputTokens > 0
  );
}

export function getAgentById(id: string): AgentDefinition | undefined {
  if (typeof id !== 'string') return undefined;
  const trimmed = id.trim();
  return AGENT_INDEX.get(trimmed);
}
