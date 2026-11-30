<?php
/**
 * Plugin Name: Pronuvia Store Access
 * Description: Lets the Pronuvia portal's server use the WooCommerce Store API (cart, shipping rates and totals at checkout) on a site that keeps the Store API from logged-out visitors (snippet "Hide product data feed from logged-out visitors"). Only requests carrying the secret key PRONUVIA_STORE_API_KEY (set in wp-config.php) get through; for everyone else nothing changes.
 * Version:     1.0.0
 * Author:      Pronuvia
 * Requires PHP: 7.4
 *
 * The portal sends the key in the X-Pronuvia-Store-Key header (env
 * WOO_STORE_API_KEY on Vercel). The snippet answers a logged-out Store API
 * request with the error "pronuvia_login_required" (rest_pre_dispatch,
 * priority 10); this runs after it and lifts exactly that error, only for
 * /wc/store routes and only when the key matches. Without the constant in
 * wp-config.php the plugin does nothing.
 */

defined( 'ABSPATH' ) || exit;

/** The request carries the portal's key. */
function pronuvia_store_access_key_ok() {
	if ( ! defined( 'PRONUVIA_STORE_API_KEY' ) || '' === (string) PRONUVIA_STORE_API_KEY ) {
		return false;
	}
	$sent = isset( $_SERVER['HTTP_X_PRONUVIA_STORE_KEY'] ) ? (string) wp_unslash( $_SERVER['HTTP_X_PRONUVIA_STORE_KEY'] ) : '';
	return '' !== $sent && hash_equals( (string) PRONUVIA_STORE_API_KEY, $sent );
}

add_filter(
	'rest_pre_dispatch',
	function ( $result, $server, $request ) {
		if ( ! is_wp_error( $result ) || 'pronuvia_login_required' !== $result->get_error_code() ) {
			return $result;
		}
		if ( 0 !== strpos( (string) $request->get_route(), '/wc/store' ) ) {
			return $result;
		}
		// The portal's server: carry on as a normal (guest) Store API request
		return pronuvia_store_access_key_ok() ? null : $result;
	},
	PHP_INT_MAX,
	3
);
