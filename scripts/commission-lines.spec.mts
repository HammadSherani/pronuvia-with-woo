// Commission lines, end to end on a TEST database (never the live one):
// approve, modify, reject, partial refund before / after payout, cancellation
// after payout, payout again with the deduction, rejected payout, adjustments,
// a changed amount at approval, double approval.
//
//   DATABASE_URL=<test db url> WOO_URL=http://127.0.0.1:9 tsx --conditions=react-server --env-file=.env scripts/commission-lines.spec.mts --db=<test db>
//
// It creates its own doctor, rep and orders (emails ending in @e2e-test.example.invalid)
// and removes them at the end.
import { prisma } from "@/lib/db/prisma";
import { applyCommissionReview } from "@/lib/orders/commission-review";
import { creditReviewedOrder } from "@/lib/withdrawals/credit-order";
import { applyCommissionRefunds } from "@/lib/withdrawals/commission-refund";
import { applyStatusLocally } from "@/lib/orders/order-woo";
import { reconcileOrderCommission, rebuildPayoutRequests, groupPayoutLines } from "@/lib/commission/lines";
import { approvePayout, rejectPayout, restorePayout } from "@/lib/commission/payout";
import { orderCommissions } from "@/lib/commission/order-commission";
import { addCommissionAdjustment, removeCommissionAdjustment } from "@/lib/commission/adjustments";

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const dbName = new URL(process.env.DATABASE_URL!).pathname.replace(/^\//, "");
if (arg("db") !== dbName || dbName === "pronuvia") { console.error("Run on a test database, named with --db (never pronuvia)."); process.exit(1); }

const TAG = "@e2e-test.example.invalid";
let failed = 0;
const check = (name: string, pass: boolean, detail: unknown = "") => { if (!pass) failed++; console.log(pass ? "PASS" : "FAIL", name, pass ? "" : JSON.stringify(detail)); };
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

// ── fixtures ──
const bank = { bankName: "Test Bank", bankAccountNumber: "123456789", bankAccountName: "Test", routingNumber: "021000021", bankAccountType: "CHECKING" as const, bankOwnershipType: "PERSONAL" as const };
// leftovers of an interrupted run
await prisma.partneringPhysician.deleteMany({ where: { email: { in: [`spec-doc${TAG}`, `spec-doc2${TAG}`, `spec-doc3${TAG}`] } } });
await prisma.salesRepresentative.deleteMany({ where: { email: `spec-rep${TAG}` } });
const rep = await prisma.salesRepresentative.create({ data: { firstName: "Spec", lastName: "Rep", name: "Spec Rep", email: `spec-rep${TAG}`, password: "x", commission: 10, ...bank } });
const doc = await prisma.partneringPhysician.create({ data: { firstName: "Spec", lastName: "Doctor", email: `spec-doc${TAG}`, password: "x", isApproved: "APPROVED", addedByRole: "ADMIN", commission: 25, uplineCommission: 10, salesRepId: rep.id, ...bank } });
const doc2 = await prisma.partneringPhysician.create({ data: { firstName: "Spec", lastName: "Doctor Two", email: `spec-doc2${TAG}`, password: "x", isApproved: "APPROVED", addedByRole: "ADMIN", commission: 25, uplineCommission: 10, salesRepId: rep.id, ...bank } });
const doc3 = await prisma.partneringPhysician.create({ data: { firstName: "Spec", lastName: "Doctor Three", email: `spec-doc3${TAG}`, password: "x", isApproved: "APPROVED", addedByRole: "ADMIN", commission: 25, uplineCommission: 10, salesRepId: rep.id, ...bank } });
let seq = 0;
async function newOrder(date: string, subtotal = 400, physicianId = doc.id) {
  return prisma.order.create({
    data: {
      orderNumber: `SPEC-${Date.now()}-${++seq}`, physicianId, salesRepId: rep.id, items: [], subtotal, total: subtotal,
      physicianCommissionRate: 25, physicianCommissionAmount: subtotal * 0.25, salesRepCommissionRate: 10, salesRepCommissionAmount: subtotal * 0.1,
      physicianCommissionReview: "AWAITING", salesRepCommissionReview: "AWAITING", status: "PROCESSING", createdAt: new Date(date),
    },
  });
}
const review = (doctor: [string, number], salesRep: [string, number], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ physician: { status: doctor[0], amount: doctor[1], original: doctor[1] }, sales_rep: { status: salesRep[0], amount: salesRep[1], original: salesRep[1] }, ...extra });
const lines = (userId: string, status?: string) => prisma.commissionLine.findMany({ where: { userId, ...(status && { status: status as never }) }, orderBy: { createdAt: "asc" } });
const pendingReqs = (userId: string) => prisma.withdrawRequest.findMany({ where: { userId, status: "PENDING" }, orderBy: { periodKey: "asc" } });
const sum = (ls: { amount: number }[]) => Math.round(ls.reduce((s, l) => s + l.amount, 0) * 100) / 100;

try {
  // 1. Approve on the order page → lines in the order's month (Oct 2026)
  const o1 = await newOrder("2026-10-10T15:00:00Z");
  await applyCommissionReview(o1.id, review(["approved", 100], ["approved", 40]));
  await creditReviewedOrder(o1.id);
  let dl = await lines(doc.id, "PENDING");
  check("1 approve → doctor line $100 in 2026-10", dl.length === 1 && near(dl[0].amount, 100) && dl[0].periodKey === "2026-10", dl);
  let dr = await pendingReqs(doc.id);
  check("1 one payout request for October, $100", dr.length === 1 && dr[0].periodKey === "2026-10" && near(dr[0].amount, 100), dr);
  check("1 rep line $40", near(sum(await lines(rep.id, "PENDING")), 40));

  // 2. Modify before payout → the line follows (no second line)
  await applyCommissionReview(o1.id, review(["approved", 80], ["approved", 40]));
  dl = await lines(doc.id, "PENDING");
  check("2 modify to $80 → one line $80", dl.length === 1 && near(dl[0].amount, 80), dl);
  check("2 request follows ($80)", near((await pendingReqs(doc.id))[0]?.amount ?? 0, 80));

  // 3. Partial order refund before payout (25% of the items) → line goes down
  await prisma.order.update({ where: { id: o1.id }, data: { physicianClawback: 20, salesRepClawback: 10 } });
  await reconcileOrderCommission(o1.id);
  check("3 partial refund before payout → $60", near(sum(await lines(doc.id, "PENDING")), 60));
  check("3 rep → $30", near(sum(await lines(rep.id, "PENDING")), 30));

  // 4. Approval refused when the amount changed since the admin looked
  const req = (await pendingReqs(doc.id))[0];
  let refused = "";
  try { await approvePayout(req.id, { expectedAmount: 80 }); } catch (e) { refused = (e as Error).message; }
  check("4 changed amount → refused, nothing paid", /changed/.test(refused) && (await lines(doc.id, "PAID")).length === 0, refused);

  // 5. Approve the payout → its lines PAID; a second click pays nothing
  const paid = await approvePayout(req.id, { expectedAmount: 60 });
  const again = await approvePayout(req.id, { expectedAmount: 60 }).catch(() => null);
  check("5 payout approved $60", near(paid?.amount ?? 0, 60), paid);
  check("5 double approval pays nothing", again === null);
  check("5 line PAID, nothing pending", (await lines(doc.id, "PAID")).length === 1 && (await lines(doc.id, "PENDING")).length === 0);
  check("5 order marked paid out for the doctor", !!(await prisma.order.findUnique({ where: { id: o1.id } }))?.physicianCommissionPaidOutAt);

  // 6. Partial refund AFTER payout → deduction (−$15) waiting for the next payout
  await prisma.order.update({ where: { id: o1.id }, data: { physicianClawback: 35 } });
  await reconcileOrderCommission(o1.id);
  dl = await lines(doc.id, "PENDING");
  check("6 refund after payout → deduction −$15", dl.length === 1 && dl[0].kind === "DEDUCTION" && near(dl[0].amount, -15), dl);
  dr = await pendingReqs(doc.id);
  check("6 nothing to pay yet: a −$15 request that can't be approved", dr.length === 1 && near(dr[0].amount, -15), dr);
  let noPay = "";
  try { await approvePayout(dr[0].id, { expectedAmount: -15 }); } catch (e) { noPay = (e as Error).message; }
  check("6 approving a deduction-only request is refused", /Nothing to pay/.test(noPay), noPay);

  // 7. Next month's commission → the payout nets the deduction (payout again, correct amount)
  const o2 = await newOrder("2026-11-05T15:00:00Z", 200);
  await applyCommissionReview(o2.id, review(["approved", 50], ["approved", 20]));
  await creditReviewedOrder(o2.id);
  dr = await pendingReqs(doc.id);
  check("7 one request (Nov) = $50 − $15 = $35", dr.length === 1 && dr[0].periodKey === "2026-11" && near(dr[0].amount, 35), dr);
  const p2 = await approvePayout(dr[0].id, { expectedAmount: 35 });
  check("7 paid $35; deduction settled", near(p2?.amount ?? 0, 35) && (await lines(doc.id, "PENDING")).length === 0);

  // 8. Cancellation after payout → the rest of the paid commission comes off the next payout
  await applyStatusLocally(o2.id, "CANCELLED");
  dl = await lines(doc.id, "PENDING");
  check("8 cancelled after payout → deduction −$50", dl.length === 1 && near(dl[0].amount, -50), dl);
  // …and un-cancelling gives it back
  await applyStatusLocally(o2.id, "PROCESSING");
  check("8 un-cancelled → deduction gone", (await lines(doc.id, "PENDING")).length === 0);
  await applyStatusLocally(o2.id, "CANCELLED");

  // 9. Cancellation before payout → the pending line just goes
  const o3 = await newOrder("2026-11-12T15:00:00Z", 400);
  await applyCommissionReview(o3.id, review(["approved", 100], ["approved", 40]));
  await creditReviewedOrder(o3.id);
  check("9 o3 approved: Nov request $100 − $50 = $50", near((await pendingReqs(doc.id))[0]?.amount ?? 0, 50));
  await applyStatusLocally(o3.id, "CANCELLED");
  dr = await pendingReqs(doc.id);
  check("9 cancelled before payout → only the −$50 deduction is left", near(sum(await lines(doc.id, "PENDING")), -50) && dr.length === 1, dr);

  // 10. WP "Refund commission" after payout (rep, order o1): −$10 off the rep's next payout
  const repReq = (await pendingReqs(rep.id))[0];
  await approvePayout(repReq.id, { expectedAmount: repReq.amount });
  await applyCommissionRefunds(o1.id, review(["approved", 80], ["approved", 40], {}).replace('"sales_rep":{"status":"approved","amount":40,"original":40}', '"sales_rep":{"status":"approved","amount":40,"original":40,"refunds":[{"id":"r1","amount":10,"note":"spec"}]}'));
  const rl = await lines(rep.id, "PENDING");
  check("10 refund commission after payout → rep deduction −$10", rl.some((l) => l.kind === "DEDUCTION" && near(l.amount, -10)), rl);
  await applyCommissionRefunds(o1.id, review(["approved", 80], ["approved", 40]).replace('"sales_rep":{"status":"approved","amount":40,"original":40}', '"sales_rep":{"status":"approved","amount":40,"original":40,"refunds":[{"id":"r1","amount":10,"note":"spec"}]}'));
  check("10 the same refund again changes nothing", near(sum(await lines(rep.id, "PENDING")), sum(rl)));

  // 11. Adjustment on an order: in that order's month; removable while unpaid
  const adj = await addCommissionAdjustment({ userId: doc.id, userRole: "PHYSICIAN", orderId: o1.id, amount: 25, reason: "spec bonus" });
  check("11 adjustment +$25 in 2026-10", adj.periodKey === "2026-10");
  dr = await pendingReqs(doc.id);
  check("11 October request $25; the −$50 deduction moves onto it (next payout) → −$25", dr.length === 1 && dr[0].periodKey === "2026-10" && near(dr[0].amount, -25), dr);
  check("11 adjustment removed while unpaid", await removeCommissionAdjustment(adj.id));
  let wrong = "";
  try { await addCommissionAdjustment({ userId: rep.id, userRole: "SALES_REP", orderId: (await newOrder("2026-11-20T15:00:00Z")).id.replace(/.$/, "0"), amount: 5, reason: "x" }); } catch (e) { wrong = (e as Error).message; }
  check("11 adjustment on someone else's / unknown order refused", wrong.length > 0, wrong);

  // 12. Rejected payout: positive lines cancelled (not paid, not recreated); deductions carry on
  const o4 = await newOrder("2026-12-02T15:00:00Z", 800);
  await applyCommissionReview(o4.id, review(["approved", 200], ["approved", 80]));
  await creditReviewedOrder(o4.id);
  dr = await pendingReqs(doc.id);
  const dec = dr.find((r) => r.amount > 0)!;
  check("12 December request $200 − $50 = $150", near(dec.amount, 150), dr);
  await rejectPayout(dec.id, { adminNote: "spec reject" });
  check("12 rejected: the $200 line is CANCELLED", (await lines(doc.id, "CANCELLED")).some((l) => near(l.amount, 200)));
  await reconcileOrderCommission(o4.id);
  check("12 not recreated by a refresh", !(await lines(doc.id, "PENDING")).some((l) => l.orderId === o4.id && l.amount > 0));
  check("12 the −$50 deduction is still waiting", near(sum(await lines(doc.id, "PENDING")), -50));

  // 13. A rejected commission on WP before payout → no line
  const o5 = await newOrder("2026-12-05T15:00:00Z", 400);
  await applyCommissionReview(o5.id, review(["rejected", 100], ["approved", 40]));
  await creditReviewedOrder(o5.id);
  check("13 rejected doctor commission → no doctor line", !(await lines(doc.id)).some((l) => l.orderId === o5.id));
  check("13 approved rep commission → rep line $40", (await lines(rep.id, "PENDING")).some((l) => l.orderId === o5.id && near(l.amount, 40)));

  // 14. Client test 12/4 (DF DL): November $52.50 waiting, December $221.50 paid,
  // then half of that order refunded (−$110.75) while December has $37.50 more.
  // The deduction must come off November AND December: one payout of −$20.75
  // that can't be approved, never a $37.50 payout while the doctor owes money.
  const nov = await newOrder("2026-11-10T15:00:00Z", 210, doc2.id);
  const dec1 = await newOrder("2026-12-01T15:00:00Z", 886, doc2.id);
  for (const [o, amt] of [[nov, 52.5], [dec1, 221.5]] as const) {
    await applyCommissionReview(o.id, review(["approved", amt], ["approved", 10]));
    await creditReviewedOrder(o.id);
  }
  let d2 = await pendingReqs(doc2.id);
  check("14 two payouts: Nov $52.50, Dec $221.50", d2.length === 2 && near(d2[0].amount, 52.5) && near(d2[1].amount, 221.5), d2);
  await approvePayout(d2[1].id, { expectedAmount: 221.5 });
  const dec2 = await newOrder("2026-12-03T15:00:00Z", 150, doc2.id);
  await applyCommissionReview(dec2.id, review(["approved", 37.5], ["approved", 10]));
  await creditReviewedOrder(dec2.id);
  await prisma.order.update({ where: { id: dec1.id }, data: { physicianClawback: 110.75 } });
  await reconcileOrderCommission(dec1.id);
  d2 = await pendingReqs(doc2.id);
  check("14 one payout Nov–Dec 2026: $52.50 + $37.50 − $110.75 = −$20.75", d2.length === 1 && d2[0].periodKey === "2026-12" && d2[0].periodFromKey === "2026-11" && near(d2[0].amount, -20.75), d2);
  let owes = "";
  try { await approvePayout(d2[0].id, { expectedAmount: -20.75 }); } catch (e) { owes = (e as Error).message; }
  check("14 it can't be approved", /Nothing to pay/.test(owes), owes);
  // A payout made before this fix (December alone, $37.50): refused while the doctor owes money
  const dec2Line = (await lines(doc2.id, "PENDING")).find((l) => l.orderId === dec2.id)!;
  const stale = await prisma.withdrawRequest.create({ data: { userId: doc2.id, userRole: "PHYSICIAN", amount: 37.5, status: "PENDING", note: "Commission payout", periodKey: "2026-12", snapshotAt: new Date() } });
  await prisma.commissionLine.update({ where: { id: dec2Line.id }, data: { payoutId: stale.id } });
  owes = "";
  try { await approvePayout(stale.id, { expectedAmount: 37.5 }); } catch (e) { owes = (e as Error).message; }
  check("14 an old-style $37.50 payout is refused: owes $20.75 overall", /owes \$20\.75 overall/.test(owes) && (await lines(doc2.id, "PAID")).every((l) => l.orderId === dec1.id), owes);
  await rebuildPayoutRequests(doc2.id, "PHYSICIAN");
  d2 = await pendingReqs(doc2.id);
  check("14 a refresh puts it back to one −$20.75 payout", d2.length === 1 && near(d2[0].amount, -20.75), d2);
  // January commission covers what is owed: one payout Nov–Jan, deduction taken off
  const jan = await newOrder("2027-01-05T15:00:00Z", 400, doc2.id);
  await applyCommissionReview(jan.id, review(["approved", 100], ["approved", 10]));
  await creditReviewedOrder(jan.id);
  d2 = await pendingReqs(doc2.id);
  check("14 January $100 → one payout Nov 2026–Jan 2027 of $79.25", d2.length === 1 && d2[0].periodFromKey === "2026-11" && d2[0].periodKey === "2027-01" && near(d2[0].amount, 79.25), d2);
  const pj = await approvePayout(d2[0].id, { expectedAmount: 79.25 });
  check("14 paid $79.25, nothing left waiting", near(pj?.amount ?? 0, 79.25) && (await lines(doc2.id, "PENDING")).length === 0, pj);
  check("14 paid in all: $221.50 + $79.25 = $300.75 = commission $411.50 − $110.75", near(sum(await lines(doc2.id, "PAID")), 300.75));

  // 15. Grouping rules on their own
  const L = (kind: string, amount: number, periodKey: string) => ({ kind, amount, periodKey });
  const show = (m: ReturnType<typeof groupPayoutLines>) => [...m].map(([k, g]) => `${g.from}..${k}:${sum(g.lines)}`).join(" ");
  check("15 deduction smaller than the oldest month: months stay apart",
    show(groupPayoutLines([L("ORDER", 100, "2026-11"), L("ORDER", 50, "2026-12"), L("DEDUCTION", -40, "2026-12")])) === "2026-11..2026-11:60 2026-12..2026-12:50");
  check("15 deduction larger: next month joins",
    show(groupPayoutLines([L("ORDER", 30, "2026-10"), L("ORDER", 30, "2026-11"), L("ORDER", 50, "2026-12"), L("DEDUCTION", -40, "2026-12")])) === "2026-10..2026-11:20 2026-12..2026-12:50");
  check("15 a negative month at the end (adjustment) joins the one before",
    show(groupPayoutLines([L("ORDER", 30, "2026-11"), L("ADJUSTMENT", -50, "2026-12")])) === "2026-11..2026-12:-20");
  check("15 only deductions: one payout, latest month",
    show(groupPayoutLines([L("DEDUCTION", -10, "2026-11"), L("DEDUCTION", -5, "2026-12")])) === "2026-11..2026-12:-15");
  check("15 no deductions: one per month",
    show(groupPayoutLines([L("ORDER", 10, "2026-11"), L("ORDER", 20, "2026-12")])) === "2026-11..2026-11:10 2026-12..2026-12:20");

  // 16. Rejected payout can be paid again: $125 order commission + −$10 adjustment = $115
  const o6 = await newOrder("2026-11-15T15:00:00Z", 500, doc3.id);
  await applyCommissionReview(o6.id, review(["approved", 125], ["approved", 50]));
  await creditReviewedOrder(o6.id);
  await addCommissionAdjustment({ userId: doc3.id, userRole: "PHYSICIAN", orderId: o6.id, amount: -10, reason: "spec minus" });
  await rebuildPayoutRequests(doc3.id, "PHYSICIAN");
  let d3 = await pendingReqs(doc3.id);
  check("16 one payout $115", d3.length === 1 && near(d3[0].amount, 115), d3);
  await rejectPayout(d3[0].id, { adminNote: "spec reject 16" });
  const rej16 = await prisma.withdrawRequest.findUniqueOrThrow({ where: { id: d3[0].id } });
  check("16 reject: request shows the $125 not paid", rej16.status === "REJECTED" && near(rej16.amount, 125), rej16);
  check("16 reject: the −$10 adjustment is not forgiven (still pending)", near(sum(await lines(doc3.id, "PENDING")), -10), await lines(doc3.id));
  const o6row = await prisma.order.findUniqueOrThrow({ where: { id: o6.id } });
  const label16 = (await orderCommissions(doc3.id, "PHYSICIAN", [{ id: o6.id, status: o6row.status, review: o6row.physicianCommissionReview, amount: o6row.physicianCommissionAmount, clawback: o6row.physicianClawback }])).get(o6.id);
  check("16 Summary says payout rejected", label16?.label === "Payout rejected · not paid", label16);
  await reconcileOrderCommission(o6.id);
  check("16 a refresh does not bring it back", near(sum(await lines(doc3.id, "PENDING")), -10));

  const back = await restorePayout(rej16.id);
  check("16 restore: $125 back", near(back?.amount ?? 0, 125), back);
  d3 = await pendingReqs(doc3.id);
  check("16 restore: one payout $115 again", d3.length === 1 && near(d3[0].amount, 115), d3);
  check("16 restore: marked restored, a second restore does nothing",
    !!(await prisma.withdrawRequest.findUniqueOrThrow({ where: { id: rej16.id } })).restoredAt && (await restorePayout(rej16.id)) === null);

  await rejectPayout(d3[0].id, { adminNote: "spec reject 16b" });
  check("16 rejected again → −$10 left", near(sum(await lines(doc3.id, "PENDING")), -10));
  await applyCommissionReview(o6.id, review(["rejected", 125], ["approved", 50]));
  check("16 Woo reject → still −$10", near(sum(await lines(doc3.id, "PENDING")), -10), await lines(doc3.id));
  await applyCommissionReview(o6.id, review(["approved", 125], ["approved", 50]));
  d3 = await pendingReqs(doc3.id);
  check("16 Woo approve again → one payout $115", d3.length === 1 && near(d3[0].amount, 115), { d3, lines: await lines(doc3.id) });
  await approvePayout(d3[0].id, { expectedAmount: 115 });
  check("16 approved: $115 paid, nothing doubled", near(sum(await lines(doc3.id, "PAID")), 115) && (await lines(doc3.id, "PENDING")).length === 0, await lines(doc3.id));
} finally {
  // clean up everything this run made
  const ids = [doc.id, doc2.id, doc3.id, rep.id];
  const orderIds = (await prisma.order.findMany({ where: { orderNumber: { startsWith: "SPEC-" } }, select: { id: true } })).map((o) => o.id);
  await prisma.commissionLine.deleteMany({ where: { userId: { in: ids } } });
  await prisma.withdrawRequest.deleteMany({ where: { userId: { in: ids } } });
  await prisma.commissionEvent.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.commissionRefund.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.partneringPhysician.deleteMany({ where: { id: { in: [doc.id, doc2.id, doc3.id] } } });
  await prisma.salesRepresentative.deleteMany({ where: { id: rep.id } });
  await prisma.$disconnect();
}
console.log(failed ? `${failed} FAILED` : "ALL PASS");
process.exit(failed ? 1 : 0);
