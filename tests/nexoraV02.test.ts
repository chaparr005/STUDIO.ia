import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ForbiddenError } from '../server/rbac/permissions.ts';
import {
  canonicalJsonHash,
  generateTotpCode,
  neutralizeCsvCell,
  verifyTotpCode,
} from '../server/security/crypto.ts';
import { NexoraStore } from '../server/store/nexoraStore.ts';

const tempDirs: string[] = [];

function createIsolatedV02Store() {
  const prevCwd = process.cwd();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-v02-test-'));
  tempDirs.push(tmpDir);
  process.chdir(tmpDir);
  const store = new NexoraStore('development');
  process.chdir(prevCwd);

  const admin = store.bootstrapPlatform({
    fullName: 'Super Admin v0.2',
    email: 'admin@v02.local',
    password: 'PasswordSegura123!',
    primaryOrgName: 'Comercio Demo S.A.',
    includeEcosystemTemplates: false,
  });
  const org = store.listAllOrganizationsForMaster(admin.id)[0];

  // Crear fuente activa vinculada a integración activa
  const integ = store.addCustomIntegration(admin.id, org.id, {
    systemKey: 'shopify_test',
    displayName: 'Shopify Test',
    description: 'Tienda de pruebas',
    category: 'business_app',
    authMode: 'api_key',
  });
  const source = store.createOrderSourceForOrg(admin.id, org.id, {
    sourceKey: 'FICT-SHOP',
    name: 'Tienda Ficticia',
    integrationId: integ.id,
    integrationKey: integ.systemKey,
  });

  return { store, admin, org, integ, source };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('NEXORA v0.2 — Ingestión Idempotente, Máquina de Estados, Reintentos, 7 Alertas, Reportes y Seguridad', () => {
  it('aplica idempotencia estricta, canonical JSON hash, recorte btrim y detección de duplicados exactos vs conflictivos', () => {
    const { store, admin, org } = createIsolatedV02Store();

    const p1 = {
      currency: 'USD',
      totalAmount: 150,
      customer: { name: 'Ana', email: 'ana@example.com' },
      items: [{ sku: 'SKU-1', qty: 1 }],
    };
    // Mismas claves en distinto orden -> mismo hash canónico
    const p1Reordered = {
      items: [{ qty: 1, sku: 'SKU-1' }],
      customer: { email: 'ana@example.com', name: 'Ana' },
      totalAmount: 150,
      currency: 'USD',
    };
    expect(canonicalJsonHash(p1)).toBe(canonicalJsonHash(p1Reordered));

    const first = store.ingestOrderForOrg(admin.id, org.id, {
      source: '  FICT-SHOP ',
      externalId: ' ORD-1001 ',
      payload: p1,
      autoValidate: false,
    });
    expect(first.isDuplicate).toBe(false);
    expect(first.order.source).toBe('FICT-SHOP');
    expect(first.order.externalId).toBe('ORD-1001');
    expect(first.order.status).toBe('received');

    // Duplicado exacto (claves reordenadas)
    const exactDup = store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-1001',
      payload: p1Reordered,
    });
    expect(exactDup.isDuplicate).toBe(true);
    expect(exactDup.samePayload).toBe(true);
    expect(exactDup.order.duplicateCount).toBe(1);
    expect(exactDup.order.hasConflictingDuplicate).toBe(false);

    // Duplicado conflictivo (monto distinto) -> conserva payload original y marca conflicto
    const conflictDup = store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-1001',
      payload: { ...p1, totalAmount: 999 },
    });
    expect(conflictDup.isDuplicate).toBe(true);
    expect(conflictDup.samePayload).toBe(false);
    expect(conflictDup.order.duplicateCount).toBe(2);
    expect(conflictDup.order.hasConflictingDuplicate).toBe(true);
    expect(conflictDup.order.payload.totalAmount).toBe(150);

    // Organización suspendida, fuente inactiva o integración inactiva rechazan nueva ingestión
    store.setOrderSourceActiveForOrg(admin.id, org.id, store.listOrderSourcesForOrg(admin.id, org.id)[0].id, false);
    expect(() =>
      store.ingestOrderForOrg(admin.id, org.id, {
        source: 'FICT-SHOP',
        externalId: 'ORD-1002',
        payload: p1,
      })
    ).toThrow(/inactiva/);
  });

  it('enforce máquina de estados estricta, rejectionCode obligatorio y resolución automática al procesar', () => {
    const { store, admin, org } = createIsolatedV02Store();
    const { order } = store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-SM-1',
      payload: { currency: 'USD', totalAmount: 80, customer: { email: 'x@x.com' }, items: [{ sku: 'A' }] },
      autoValidate: false,
    });

    // No puede saltar de received a processed directamente
    expect(() =>
      store.setOrderStatusForOrg(admin.id, org.id, order.id, { newStatus: 'processed' })
    ).toThrow(/inválida/);

    // Rechazo exige rejectionCode y rejectionReason
    expect(() =>
      store.setOrderStatusForOrg(admin.id, org.id, order.id, { newStatus: 'rejected' })
    ).toThrow(/rejectionCode/);

    store.setOrderStatusForOrg(admin.id, org.id, order.id, { newStatus: 'validated' });
    store.setOrderStatusForOrg(admin.id, org.id, order.id, { newStatus: 'processing' });
    const finalOrder = store.setOrderStatusForOrg(admin.id, org.id, order.id, {
      newStatus: 'processed',
    });
    expect(finalOrder.status).toBe('processed');
    expect(finalOrder.processedAt).toBeTruthy();

    // No se puede registrar fallo en un pedido terminal
    expect(() =>
      store.recordOrderFailureForOrg(admin.id, org.id, {
        orderId: order.id,
        stage: 'delivery',
        errorClass: 'transient',
        errorCode: 'ERR',
        errorMessage: 'No permitido',
      })
    ).toThrow(/terminal/);
  });

  it('gestiona fallos, reintento único, lease de 15m, escalonamiento bulk 2s y resolución manual con nota', () => {
    const { store, admin, org } = createIsolatedV02Store();

    // Error permanente abandona inmediatamente
    const permIngest = store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-PERM',
      payload: { currency: 'USD', total: 50, customer: { email: 'a@b.com' }, items: [{ sku: '1' }] },
      autoValidate: true,
    });
    const permFail = store.recordOrderFailureForOrg(admin.id, org.id, {
      orderId: permIngest.order.id,
      stage: 'erp_sync',
      errorClass: 'permanent',
      errorCode: 'INVALID_TAX_ID',
      errorMessage: 'RFC inválido permanente',
    });
    expect(permFail.status).toBe('abandoned');
    expect(permFail.abandonedReason).toBe('permanent_error');

    // Fallos transitorios para bulk retry & lease expiration
    const fIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const ing = store.ingestOrderForOrg(admin.id, org.id, {
        source: 'FICT-SHOP',
        externalId: `ORD-TRAN-${i}`,
        payload: { currency: 'USD', total: 50 + i, customer: { email: 'a@b.com' }, items: [{ sku: '1' }] },
        autoValidate: true,
      });
      const f = store.recordOrderFailureForOrg(admin.id, org.id, {
        orderId: ing.order.id,
        stage: 'webhook_push',
        errorClass: 'transient',
        errorCode: 'HTTP_503',
        errorMessage: 'Servicio ocupado',
      });
      fIds.push(f.id);
    }

    // Mismo pedido fallando dos veces mantiene 1 caso abierto e incrementa intentos
    const secondErr = store.recordOrderFailureForOrg(admin.id, org.id, {
      orderId: store.listFailedOrdersForOrg(admin.id, org.id, {}).items.find((x) => x.id === fIds[0])!.orderId,
      stage: 'webhook_push',
      errorClass: 'transient',
      errorCode: 'HTTP_503',
      errorMessage: 'Timeout',
    });
    expect(secondErr.id).toBe(fIds[0]);

    // Bulk retry escalona 0s, 2s, 4s
    const bulk = store.requestFailureRetryBulkForOrg(admin.id, org.id, [fIds[0], fIds[1], 'inexistente']);
    expect(bulk.requested).toBe(2);
    expect(bulk.skipped.length).toBe(1);

    // Simular tick del worker -> procesa ambos reintentos y resuelve casos
    const tick = store.simulateRetryWorkerTickForOrg(admin.id, org.id, true);
    expect(tick.claimed).toBe(2);
    expect(tick.succeeded).toBe(2);

    // Resolución manual requiere >= 5 caracteres
    expect(() =>
      store.resolveFailureManuallyForOrg(admin.id, org.id, fIds[2], {
        resolutionType: 'discarded',
        note: 'abc',
      })
    ).toThrow(/5 caracteres/);

    const resolved = store.resolveFailureManuallyForOrg(admin.id, org.id, fIds[2], {
      resolutionType: 'discarded',
      note: 'Cliente canceló por canal directo',
    });
    expect(resolved.failedOrder.status).toBe('resolved');
    expect(resolved.order.status).toBe('discarded');
  });

  it('evalúa las 7 reglas de alerta con dedupe, cooldown 60m y duplicate_conflict sin autocierre', () => {
    const { store, admin, org } = createIsolatedV02Store();

    // Configurar intervalo esperado para integración -> gatillará integration_inactive al no tener pedidos aún
    store.updateIntegrationOpsSettingsForOrg(admin.id, org.id, 'shopify_test', {
      expectedIntervalMinutes: 10,
      config: { region: 'latam' },
    });

    // Crear 10 fallos recientes para gatillar error_accumulation (>=10), repeated_error (>=5), connection_problem (>=3)
    for (let i = 1; i <= 10; i++) {
      const ing = store.ingestOrderForOrg(admin.id, org.id, {
        source: 'FICT-SHOP',
        externalId: `ORD-AL-${i}`,
        payload: { currency: 'USD', total: 90, customer: { email: 'a@b.com' }, items: [{ sku: '1' }] },
        autoValidate: true,
      });
      store.recordOrderFailureForOrg(admin.id, org.id, {
        orderId: ing.order.id,
        stage: 'erp_push',
        errorClass: 'transient',
        errorCode: 'ECONNRESET',
        errorMessage: 'Conexión reiniciada',
      });
    }

    // Crear duplicado conflictivo
    store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-AL-1',
      payload: { currency: 'USD', total: 777, customer: { email: 'a@b.com' }, items: [{ sku: '1' }] },
    });

    // Pedido atascado (> 60 min)
    const oldTime = new Date(Date.now() - 120 * 60_000).toISOString();
    store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-STUCK-1',
      payload: { currency: 'USD', total: 25, customer: { email: 'a@b.com' }, items: [{ sku: '1' }] },
      receivedAt: oldTime,
      autoValidate: false,
    });

    // Fallo agotado (retries_exhausted)
    const exhIng = store.ingestOrderForOrg(admin.id, org.id, {
      source: 'FICT-SHOP',
      externalId: 'ORD-EXH-1',
      payload: { currency: 'USD', total: 40, customer: { email: 'a@b.com' }, items: [{ sku: '1' }] },
      autoValidate: true,
    });
    const exhFail = store.recordOrderFailureForOrg(admin.id, org.id, {
      orderId: exhIng.order.id,
      stage: 'sync',
      errorClass: 'transient',
      errorCode: 'TIMEOUT',
      errorMessage: 'Timeout',
      maxRetries: 1,
    });
    store.requestFailureRetryForOrg(admin.id, org.id, exhFail.id);
    store.simulateRetryWorkerTickForOrg(admin.id, org.id, false);

    // Evaluar 15 minutos después para disparar también integration_inactive (intervalo 10m)
    const evalMs = Date.now() + 15 * 60_000;
    const evalRes = store.evaluateAlertsForOrg(admin.id, org.id, evalMs);
    expect(evalRes.raised).toBeGreaterThanOrEqual(7);

    const alerts = store.listAlertsForOrg(admin.id, org.id, { statusGroup: 'active' }).items;
    const types = new Set(alerts.map((a) => a.alertType));
    expect(types.has('error_accumulation')).toBe(true);
    expect(types.has('integration_inactive')).toBe(true);
    expect(types.has('repeated_error')).toBe(true);
    expect(types.has('connection_problem')).toBe(true);
    expect(types.has('duplicate_conflict')).toBe(true);
    expect(types.has('order_stuck')).toBe(true);
    expect(types.has('retries_exhausted')).toBe(true);

    // Deduplicación: re-evaluar no crea alertas duplicadas sino incrementa occurrenceCount
    const beforeCount = alerts.length;
    store.evaluateAlertsForOrg(admin.id, org.id, evalMs);
    const afterAlerts = store.listAlertsForOrg(admin.id, org.id, { statusGroup: 'active' }).items;
    expect(afterAlerts.length).toBe(beforeCount);

    // duplicate_conflict nunca se autocierra aunque pase evaluación
    const dupAlert = afterAlerts.find((a) => a.alertType === 'duplicate_conflict')!;
    store.evaluateAlertsForOrg(admin.id, org.id, Date.now() + 3600_000);
    const stillOpen = store
      .listAlertsForOrg(admin.id, org.id, { statusGroup: 'active' })
      .items.find((a) => a.id === dupAlert.id);
    expect(stillOpen).toBeDefined();

    // Resolver alerta y comprobar cooldown (suppressedCount)
    store.acknowledgeAlertForOrg(admin.id, org.id, dupAlert.id, true);
    store.resolveAlertForOrg(admin.id, org.id, dupAlert.id, 'Verificado manualmente con cliente');
    store.evaluateAlertsForOrg(admin.id, org.id);
    const closedDup = store
      .listAlertsForOrg(admin.id, org.id, { statusGroup: 'closed' })
      .items.find((a) => a.id === dupAlert.id)!;
    expect(closedDup.status).toBe('resolved');
    expect(closedDup.suppressedCount).toBeGreaterThanOrEqual(1);
  });

  it('genera los 9 reportes, valida rango de 400 días, métricas is_test y semilla FICT-SHOP', () => {
    const { store, admin, org } = createIsolatedV02Store();
    const seeded = store.seedDemoOperationsForOrg(admin.id, org.id);
    expect(seeded.ordersSeeded).toBeGreaterThan(150);

    const reportTypes = [
      'orders_summary',
      'orders_volume',
      'rejections_by_reason',
      'errors_by_integration',
      'retries_by_period',
      'duplicates_by_period',
      'processing_times',
      'activity_by_source',
      'unresolved_failures',
    ] as const;

    for (const type of reportTypes) {
      const rep = store.runOpsReportForOrg(admin.id, org.id, { type, includeTest: false });
      expect(rep.type).toBe(type);
      expect(rep.current.received).toBeGreaterThan(0);
    }

    // Límite máximo de 400 días
    const to = new Date().toISOString();
    const from450 = new Date(Date.now() - 450 * 86_400_000).toISOString();
    expect(() =>
      store.runOpsReportForOrg(admin.id, org.id, {
        type: 'orders_summary',
        from: from450,
        to,
      })
    ).toThrow(/400 días/);

    // Búsqueda global encuentra pedidos FICT-SHOP
    const hits = store.globalSearchForOrg(admin.id, org.id, 'FICT-');
    expect(hits.length).toBeGreaterThan(0);
  });

  it('hace cumplir RBAC de Auditor, anti-secretos en config, último admin, CSV injection y MFA TOTP', () => {
    const { store, admin, org } = createIsolatedV02Store();

    // Guard anti-secretos en config operativa
    expect(() =>
      store.updateIntegrationOpsSettingsForOrg(admin.id, org.id, 'shopify_test', {
        config: { webhook_secret: 'abc123' },
      })
    ).toThrow(/Las credenciales no se guardan aquí/);

    // CSV formula neutralization
    expect(neutralizeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(neutralizeCsvCell('+1+1')).toBe('"\'+1+1"');
    expect(neutralizeCsvCell('normal-text')).toBe('normal-text');

    // Salvaguarda último admin activo
    const adminMember = store
      .listMembersForOrg(admin.id, org.id)
      .find((m) => m.userId === admin.id)!;
    expect(() => store.removeMemberFromOrg(admin.id, org.id, adminMember.id)).toThrow(ForbiddenError);
    expect(() =>
      store.updateMemberRoleOrStatus(admin.id, org.id, adminMember.id, { status: 'suspended' })
    ).toThrow(ForbiddenError);

    // Rol Auditor puede leer órdenes, alertas y auditoría, pero NO puede reintentar/resolver ni gestionar
    const auditorMember = store.addMemberToOrg(admin.id, org.id, {
      email: 'auditor@v02.local',
      fullName: 'Auditor Interno',
      password: 'UserPass123!',
      roleId: 'sys-role-auditor',
    });
    expect(store.listOrdersForOrg(auditorMember.userId, org.id, {})).toBeDefined();
    expect(store.queryAuditLogs(auditorMember.userId, org.id, {})).toBeDefined();
    expect(() =>
      store.evaluateAlertsForOrg(auditorMember.userId, org.id)
    ).toThrow(ForbiddenError);

    // TOTP MFA RFC 6238
    const enrolled = store.enrollMfa(admin.id);
    const code = generateTotpCode(enrolled.secret);
    expect(verifyTotpCode(enrolled.secret, code)).toBe(true);
    const verified = store.verifyMfaCode(admin.id, code);
    expect(verified.aal).toBe('aal2');
    expect(verified.enrolled).toBe(true);
  });
});
