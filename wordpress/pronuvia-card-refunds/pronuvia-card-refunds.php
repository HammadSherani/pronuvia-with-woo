<?php
/**
 * Plugin Name: Pronuvia Card Refunds
 * Description: Orders paid by card on the Pronuvia portal (payment method "pronuvia_stripe") get a "Refund … via Pronuvia (card)" button on the WooCommerce order page instead of "Refund … manually". The refund is recorded in WooCommerce as usual; the Pronuvia portal then sends the money back to the card in Stripe and adds an order note with the Stripe refund id (or the reason it failed, retried daily). This payment method is never offered at the WooCommerce checkout.
 * Version:     1.0.0
 * Author:      Pronuvia
 * Requires PHP: 7.4
 * WC requires at least: 8.0
 *
 * Why: the card payment is taken by the Pronuvia portal (Stripe), not by a
 * WooCommerce payment plugin, so WooCommerce had no gateway for these orders
 * and only offered "Refund manually", which looked as if the card would not
 * be credited. It always was: the portal refunds the card for every refund
 * made here (lib/orders/refunds.ts). This plugin only names that properly.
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
				$this->method_title       = 'Pronuvia (card)';
				$this->method_description = 'Card payments taken on the Pronuvia portal (Stripe). Refunds made on the order page are sent back to the card by the portal. Not offered at checkout.';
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
			 * The refund is recorded by WooCommerce; the Pronuvia portal picks it up
			 * (webhook / refresh) and refunds the card in Stripe, then notes the result
			 * on the order. Nothing to call from here.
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
