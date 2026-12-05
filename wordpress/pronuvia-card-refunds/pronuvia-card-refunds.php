<?php
/**
 * Plugin Name: Pronuvia Card Refunds
 * Description: Orders paid by card on the Pronuvia portal (payment method "pronuvia_stripe") get a "Refund … via Stripe" button on the WooCommerce order page, next to "Refund … manually", the same as on login2. "Via Stripe" sends the money back to the card: the Pronuvia portal refunds it in Stripe and adds an order note with the Stripe refund id (or the reason it failed, retried daily). "Manually" only records a refund already made outside the system; the card is not touched. This payment method is never offered at the WooCommerce checkout.
 * Version:     1.1.0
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
