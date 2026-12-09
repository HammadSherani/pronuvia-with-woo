<?php
/**
 * Plugin Name: Pronuvia Card Refunds
 * Description: Orders paid by card on the Pronuvia portal (payment method "pronuvia_stripe") get a "Refund … via Stripe" button on the WooCommerce order page, next to "Refund … manually", the same as on login2. "Via Stripe" sends the money back to the card: the Pronuvia portal refunds it in Stripe and adds an order note with the Stripe refund id (or the reason it failed, retried daily). "Manually" only records a refund already made outside the system; the card is not touched. This payment method is never offered at the WooCommerce checkout.
 * Version:     1.2.0
 * Author:      Pronuvia
 * Requires PHP: 7.4
 * WC requires at least: 8.0
 *
 * Why: the card payment is taken by the Pronuvia portal (Stripe), not by a
 * WooCommerce payment plugin, so without a gateway WooCommerce only offers
 * "Refund manually". With it, a refund through this gateway is saved with
 * refunded_payment = true, and the portal refunds the card only for those
 * (lib/orders/refunds.ts, wooRefundKind).
 */

defined( 'ABSPATH' ) || exit;

add_action(
	'plugins_loaded',
	function () {
		if ( ! class_exists( 'WC_Payment_Gateway' ) || class_exists( 'Pronuvia_Card_Gateway' ) ) {
			return;
		}

		class Pronuvia_Card_Gateway extends WC_Payment_Gateway {

			public function __construct() {
				$this->id                 = 'pronuvia_stripe';
				// WooCommerce names the refund button after method_title: "Refund $… via Stripe"
				$this->method_title       = 'Stripe';
				$this->method_description = 'Card payments taken on the Pronuvia portal (Stripe). "Refund … via Stripe" on the order page sends the money back to the card (the portal does it in Stripe); "Refund … manually" only records it. Not offered at checkout.';
				$this->title              = 'Credit / Debit Card';
				$this->has_fields         = false;
				$this->supports           = array( 'refunds' );
				$this->enabled            = 'no';
			}

			/** Never offered at the WooCommerce checkout: buyers pay on the Pronuvia portal. */
			public function is_available() {
				return false;
			}

			public function process_payment( $order_id ) {
				return array( 'result' => 'failure' );
			}

			/**
			 * Returning true makes WooCommerce save the refund with refunded_payment;
			 * the Pronuvia portal picks it up (webhook / refresh), refunds the card in
			 * Stripe and notes the result on the order. Nothing to call from here.
			 */
			public function process_refund( $order_id, $amount = null, $reason = '' ) {
				return true;
			}

			/** Only the portal's own card orders. */
			public function can_refund_order( $order ) {
				return $order && $this->id === $order->get_payment_method() && $this->supports( 'refunds' );
			}
		}

		add_filter(
			'woocommerce_payment_gateways',
			function ( $gateways ) {
				$gateways[] = 'Pronuvia_Card_Gateway';
				return $gateways;
			}
		);
	}
);

/**
 * Refunded, shipping kept. Once all of a Pronuvia order's products are
 * refunded, the portal sets the order to Refunded here as well (with meta
 * pronuvia_status = REFUNDED), even when the shipping fee was kept. WooCommerce
 * would then refund what is left (the shipping) by itself
 * (wc_order_fully_refunded): not for that change. An order set to Refunded by
 * hand in WP admin is refunded in full by WooCommerce, as before.
 */
add_action(
	'woocommerce_order_status_refunded',
	function ( $order_id, $order = null ) {
		$order = $order instanceof WC_Order ? $order : wc_get_order( $order_id );
		if ( $order && '' !== (string) $order->get_meta( 'pronuvia_order_id' ) && 'REFUNDED' === $order->get_meta( 'pronuvia_status' ) ) {
			$GLOBALS['pronuvia_keep_rest'] = remove_action( 'woocommerce_order_status_refunded', 'wc_order_fully_refunded' );
		}
	},
	9,
	2
);
// Back on for any other order in the same request
add_action(
	'woocommerce_order_status_refunded',
	function () {
		if ( ! empty( $GLOBALS['pronuvia_keep_rest'] ) ) {
			add_action( 'woocommerce_order_status_refunded', 'wc_order_fully_refunded' );
			$GLOBALS['pronuvia_keep_rest'] = false;
		}
	},
	11
);
