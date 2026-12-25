/**
 * Unified protocol capability declarations for Node.js KingoLive clients (P1-01).
 */

export const VALID_STAGES = Object.freeze(new Set(['PRE', 'FORMAL', 'SUPPLEMENT']));

export function defineProtocolCapabilities({
  client,
  stage,
  supportsClassSelection,
  supportsCourseSelection,
  supportsOfficialRemaining,
  supportsOfficialReadbackDetail,
  supportsAdjustment,
  notes = '',
}) {
  if (!VALID_STAGES.has(stage)) {
    throw new Error(`Unsupported protocol stage: ${stage}`);
  }
  return Object.freeze({
    client: String(client || ''),
    stage,
    supportsClassSelection: Boolean(supportsClassSelection),
    supportsCourseSelection: Boolean(supportsCourseSelection),
    supportsOfficialRemaining: Boolean(supportsOfficialRemaining),
    supportsOfficialReadbackDetail: Boolean(supportsOfficialReadbackDetail),
    supportsAdjustment: Boolean(supportsAdjustment),
    notes: String(notes || ''),
  });
}

export function validateTaskCapabilities(task = {}, caps) {
  const reasons = [];
  if (!caps || typeof caps !== 'object') {
    return { ok: false, reasons: ['缺少客户端协议能力声明'] };
  }
  const requestedStage = String(task.stage || '').trim().toUpperCase();
  if (requestedStage && requestedStage !== caps.stage) {
    reasons.push(`阶段不匹配：任务要求 ${requestedStage}，当前客户端仅支持 ${caps.stage}`);
  }
  const requireClass = Boolean(task.requireClassSelection || task.skbjdm || task.classId);
  if (requireClass && !caps.supportsClassSelection) {
    reasons.push(`客户端 ${caps.client} (${caps.stage}) 不支持指定教学班，禁止按教学班精度执行`);
  }
  if (task.requireOfficialRemaining && !caps.supportsOfficialRemaining) {
    reasons.push(`客户端 ${caps.client} 不提供官方教学班余量字段`);
  }
  if (task.requireOfficialReadback && !caps.supportsOfficialReadbackDetail) {
    reasons.push(`客户端 ${caps.client} 不支持官方逐课程/教学班已选明细核验`);
  }
  if (task.allowAdjustment && !caps.supportsAdjustment) {
    reasons.push(`客户端 ${caps.client} 不支持上课班调剂选项`);
  }
  return { ok: reasons.length === 0, reasons };
}
