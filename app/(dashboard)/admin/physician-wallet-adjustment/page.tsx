import { redirect } from "next/navigation";

// Commission Adjustment was removed: commission is changed only on the
// WooCommerce order (Commissions box). Old links land on Commission Payout.
export default function PhysicianWalletAdjustmentPage() {
  redirect("/admin/withdrawals");
}
