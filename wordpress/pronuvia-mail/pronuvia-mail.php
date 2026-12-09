<?php
/**
 * Plugin Name: Pronuvia Mail
 * Description: Sends the Pronuvia portal's emails (orders, refunds, payouts with their PDF statement, accounts, team alerts) through this WordPress site with wp_mail(), so they go out the same way as the site's own emails: through WP Mail SMTP, from the address set there (info@pronuvia.com). Only the portal's server can use it: it must send the secret key PRONUVIA_MAIL_KEY set in wp-config.php.
 * Version:     1.2.1
 * Author:      Pronuvia
 * Requires PHP: 7.4
 *
 * The portal POSTs JSON to /wp-json/pronuvia/v1/mail with the key in the
 * X-Pronuvia-Mail-Key header (env WP_MAIL_KEY on Vercel):
 *   { id, to, cc[], bcc[], subject, html, from: { email, name }, replyTo,
 *     attachments: [ { filename, content (base64), type } ] }
 * An id already sent in the last hour is not sent again (the portal retries
 * when an answer is lost).
 * Attachments are written to a temporary folder for wp_mail() and removed
 * right after. Without the constant in wp-config.php the route refuses
 * everything.
 *
 * It also stops WooCommerce's emails that the portal already sends itself
 * (see the filters at the end): "Processing order" and "Refunded order" for
 * Pronuvia orders, and "New account" for Pronuvia doctor / rep accounts.
 */

defined( 'ABSPATH' ) || exit;

const PRONUVIA_MAIL_MAX_ATTACHMENT_BYTES = 20971520; // 20 MB in all, as the portal caps it

/** The request carries the portal's key. */
function pronuvia_mail_key_ok( $request ) {
	if ( ! defined( 'PRONUVIA_MAIL_KEY' ) || strlen( (string) PRONUVIA_MAIL_KEY ) < 20 ) {
		return new WP_Error( 'pronuvia_mail_off', 'PRONUVIA_MAIL_KEY is not set in wp-config.php.', array( 'status' => 503 ) );
	}
	$sent = (string) $request->get_header( 'x_pronuvia_mail_key' );
	if ( '' === $sent || ! hash_equals( (string) PRONUVIA_MAIL_KEY, $sent ) ) {
		return new WP_Error( 'pronuvia_mail_forbidden', 'Wrong or missing key.', array( 'status' => 401 ) );
	}
	return true;
}

/** "a@x.com, b@y.com" or an array → valid addresses only. */
function pronuvia_mail_addresses( $value ) {
	$list = is_array( $value ) ? $value : explode( ',', (string) $value );
	$out  = array();
	foreach ( $list as $a ) {
		$a = trim( (string) $a );
		if ( '' !== $a && is_email( $a ) ) {
			$out[] = $a;
		}
	}
	return array_values( array_unique( $out ) );
}

/** One header value without line breaks (no header injection). */
function pronuvia_mail_clean( $value ) {
	return trim( str_replace( array( "\r", "\n" ), ' ', (string) $value ) );
}

function pronuvia_mail_send( $request ) {
	$p       = (array) $request->get_json_params();
	$to      = pronuvia_mail_addresses( $p['to'] ?? '' );
	$subject = pronuvia_mail_clean( $p['subject'] ?? '' );
	$html    = (string) ( $p['html'] ?? '' );
	if ( ! $to || '' === $subject || '' === $html ) {
		return new WP_Error( 'pronuvia_mail_invalid', 'to, subject and html are required.', array( 'status' => 400 ) );
	}

	// The portal tries again when an answer is lost: the same id is sent once
	$id   = preg_replace( '/[^A-Za-z0-9_-]/', '', (string) ( $p['id'] ?? '' ) );
	$seen = '' !== $id ? 'pronuvia_mail_' . md5( $id ) : '';
	if ( '' !== $seen && get_transient( $seen ) ) {
		return rest_ensure_response( array( 'sent' => true, 'blocked' => false, 'duplicate' => true ) );
	}

	$headers = array( 'Content-Type: text/html; charset=UTF-8' );
	$from    = (array) ( $p['from'] ?? array() );
	if ( ! empty( $from['email'] ) && is_email( $from['email'] ) ) {
		$name      = pronuvia_mail_clean( $from['name'] ?? '' );
		$headers[] = 'From: ' . ( '' !== $name ? $name . ' <' . $from['email'] . '>' : $from['email'] );
	}
	if ( ! empty( $p['replyTo'] ) && is_email( $p['replyTo'] ) ) {
		$headers[] = 'Reply-To: ' . $p['replyTo'];
	}
	foreach ( pronuvia_mail_addresses( $p['cc'] ?? array() ) as $a ) {
		$headers[] = 'Cc: ' . $a;
	}
	foreach ( pronuvia_mail_addresses( $p['bcc'] ?? array() ) as $a ) {
		$headers[] = 'Bcc: ' . $a;
	}

	// Attachments: wp_mail() takes file paths, so write them to a folder of their own
	$dir   = '';
	$files = array();
	$bytes = 0;
	foreach ( (array) ( $p['attachments'] ?? array() ) as $a ) {
		$data = base64_decode( (string) ( $a['content'] ?? '' ), true );
		$name = sanitize_file_name( (string) ( $a['filename'] ?? '' ) );
		if ( false === $data || '' === $name ) {
			continue;
		}
		$bytes += strlen( $data );
		if ( $bytes > PRONUVIA_MAIL_MAX_ATTACHMENT_BYTES ) {
			pronuvia_mail_cleanup( $dir, $files );
			return new WP_Error( 'pronuvia_mail_too_big', 'Attachments are too large.', array( 'status' => 413 ) );
		}
		if ( '' === $dir ) {
			$dir = trailingslashit( get_temp_dir() ) . 'pronuvia-mail-' . wp_generate_password( 16, false );
			if ( ! wp_mkdir_p( $dir ) ) {
				return new WP_Error( 'pronuvia_mail_tmp', 'Could not write the attachments.', array( 'status' => 500 ) );
			}
		}
		$path = $dir . '/' . $name;
		file_put_contents( $path, $data );
		$files[] = $path;
	}

	$error = '';
	$catch = function ( $e ) use ( &$error ) {
		$error = is_wp_error( $e ) ? $e->get_error_message() : 'unknown error';
	};
	add_action( 'wp_mail_failed', $catch );
	$GLOBALS['pronuvia_guard_blocked_mail'] = false;
	$sent = wp_mail( $to, $subject, $html, $headers, $files );
	remove_action( 'wp_mail_failed', $catch );
	pronuvia_mail_cleanup( $dir, $files );

	if ( ! $sent ) {
		return new WP_Error( 'pronuvia_mail_failed', '' !== $error ? $error : 'wp_mail() could not send the email.', array( 'status' => 502 ) );
	}
	if ( '' !== $seen ) {
		set_transient( $seen, 1, HOUR_IN_SECONDS );
	}
	// On a staging copy the Pronuvia Staging Guard may have stopped it
	return rest_ensure_response( array( 'sent' => true, 'blocked' => ! empty( $GLOBALS['pronuvia_guard_blocked_mail'] ) ) );
}

function pronuvia_mail_cleanup( $dir, $files ) {
	foreach ( $files as $f ) {
		if ( file_exists( $f ) ) {
			unlink( $f );
		}
	}
	if ( '' !== $dir && is_dir( $dir ) ) {
		rmdir( $dir );
	}
}

add_action(
	'rest_api_init',
	function () {
		register_rest_route(
			'pronuvia/v1',
			'/mail',
			array(
				'methods'             => 'POST',
				'callback'            => 'pronuvia_mail_send',
				'permission_callback' => 'pronuvia_mail_key_ok',
			)
		);
	}
);

/**
 * One email, not two. The portal already sends these itself, so WooCommerce's
 * own copy is not sent for Pronuvia orders (those carrying pronuvia_order_id):
 *   - "Processing order": the portal's "Thank you for your order" (copy to the doctor);
 *   - "Refunded order", full and partial (WooCommerce gives a partial refund its own
 *     email id): the portal's refund email (also for refunds made in WP admin).
 * Other orders keep them, as set in WooCommerce > Settings > Emails.
 */
function pronuvia_mail_is_pronuvia_order( $order ) {
	return $order instanceof WC_Order && '' !== (string) $order->get_meta( 'pronuvia_order_id' );
}
foreach ( array( 'customer_processing_order', 'customer_refunded_order', 'customer_partially_refunded_order' ) as $pronuvia_mail_email_id ) {
	add_filter(
		'woocommerce_email_enabled_' . $pronuvia_mail_email_id,
		function ( $enabled, $order ) {
			return pronuvia_mail_is_pronuvia_order( $order ) ? false : $enabled;
		},
		10,
		2
	);
}

/**
 * "New account": the portal creates a WooCommerce customer account for each
 * doctor / rep (meta pronuvia_role) and sends its own welcome email; they never
 * log in to WordPress, so WooCommerce's email is not sent for those accounts.
 * The meta may not be saved yet when the email goes out, so an account being
 * created through the API with pronuvia_role in its meta counts too.
 */
function pronuvia_mail_creating_pronuvia_customer( $set = null ) {
	static $flag = false;
	if ( null !== $set ) {
		$flag = (bool) $set;
	}
	return $flag;
}
add_filter(
	'rest_request_before_callbacks',
	function ( $response, $handler, $request ) {
		if ( $request instanceof WP_REST_Request && 'POST' === $request->get_method()
			&& preg_match( '#^/wc/v\d+/customers/?$#', $request->get_route() ) ) {
			foreach ( (array) $request->get_param( 'meta_data' ) as $m ) {
				if ( is_array( $m ) && 'pronuvia_role' === ( $m['key'] ?? '' ) ) {
					pronuvia_mail_creating_pronuvia_customer( true );
				}
			}
		}
		return $response;
	},
	10,
	3
);
add_filter(
	'woocommerce_email_enabled_customer_new_account',
	function ( $enabled, $user ) {
		if ( pronuvia_mail_creating_pronuvia_customer() ) {
			return false;
		}
		if ( $user instanceof WP_User && '' !== (string) get_user_meta( $user->ID, 'pronuvia_role', true ) ) {
			return false;
		}
		return $enabled;
	},
	10,
	2
);
