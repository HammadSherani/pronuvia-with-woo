<?php
/**
 * Plugin Name: Pronuvia SSO
 * Description: Signs the Pronuvia admin into WP admin from the Pronuvia dashboard, without a second password; and signs doctors and Medical Reps who log in here into the Pronuvia portal.
 * Version:     1.1.0
 * Author:      Pronuvia
 * Requires PHP: 7.4
 *
 * The Pronuvia dashboard (/api/woo/sso) sends the admin here with
 * ?pronuvia_sso=<token>: an HS256 JWT signed with the secret both sides share,
 * valid for 60 seconds and usable once. If it checks out, the WP user with the
 * same email (an administrator or shop manager) is logged in and taken to the
 * WP admin page in the token. Anything else stops with a message; nobody is
 * logged in.
 *
 * The other way (1.1.0): a doctor or Medical Rep logs in here as before
 * (this site's login page, the MLM login form or My Account). WordPress checks
 * the password, then sends them to the portal, already signed in there: an
 * HS256 token with the same secret, for the portal's /api/auth/wp-sso, valid
 * 60 seconds and usable once. The MLM Account Manager and My Account pages
 * also send them there. Only accounts linked to the portal (meta
 * pronuvia_user_id + pronuvia_role, set by the portal), never staff. Off until
 * PRONUVIA_APP_URL is set too (also used by the Pronuvia Applications plugin).
 * The address ?pronuvia_portal=1 on this site always leads to the portal
 * (after the login page, if not logged in).
 *
 * Setup, in wp-config.php:
 *   define( 'PRONUVIA_SSO_SECRET', '<same value as WOO_SSO_SECRET in Pronuvia>' );
 *   // Optional, only when the WP admin's email differs from the Pronuvia admin's:
 *   // define( 'PRONUVIA_SSO_USER', '<WP username>' );
 *   define( 'PRONUVIA_APP_URL', 'https://…' );  // the portal's address
 */

defined( 'ABSPATH' ) || exit;

const PRONUVIA_SSO_AUDIENCE = 'pronuvia-wp-sso';
const PRONUVIA_SSO_LEEWAY   = 30; // seconds of clock difference allowed

function pronuvia_sso_b64url_decode( $data ) {
	$data = strtr( $data, '-_', '+/' );
	$pad  = strlen( $data ) % 4;
	if ( $pad ) {
		$data .= str_repeat( '=', 4 - $pad );
	}
	return base64_decode( $data, true );
}

/**
 * The token's claims, or a WP_Error saying why it was refused.
 */
function pronuvia_sso_verify( $token, $secret ) {
	$parts = explode( '.', $token );
	if ( count( $parts ) !== 3 ) {
		return new WP_Error( 'malformed', 'Malformed sign-in link.' );
	}
	list( $h64, $p64, $s64 ) = $parts;

	$header = json_decode( (string) pronuvia_sso_b64url_decode( $h64 ), true );
	if ( ! is_array( $header ) || ( $header['alg'] ?? '' ) !== 'HS256' ) {
		return new WP_Error( 'alg', 'Unsupported sign-in link.' );
	}

	$expected = hash_hmac( 'sha256', $h64 . '.' . $p64, $secret, true );
	$given    = pronuvia_sso_b64url_decode( $s64 );
	if ( $given === false || ! hash_equals( $expected, $given ) ) {
		return new WP_Error( 'signature', 'This sign-in link is not valid.' );
	}

	$claims = json_decode( (string) pronuvia_sso_b64url_decode( $p64 ), true );
	if ( ! is_array( $claims ) ) {
		return new WP_Error( 'malformed', 'Malformed sign-in link.' );
	}
	$now = time();
	if ( ( $claims['aud'] ?? '' ) !== PRONUVIA_SSO_AUDIENCE ) {
		return new WP_Error( 'audience', 'This sign-in link is not for this site.' );
	}
	if ( empty( $claims['exp'] ) || $now > (int) $claims['exp'] + PRONUVIA_SSO_LEEWAY ) {
		return new WP_Error( 'expired', 'This sign-in link has expired. Open it again from the Pronuvia dashboard.' );
	}
	if ( ! empty( $claims['iat'] ) && (int) $claims['iat'] > $now + PRONUVIA_SSO_LEEWAY ) {
		return new WP_Error( 'future', 'This sign-in link is not valid yet. Check the server clocks.' );
	}
	if ( empty( $claims['jti'] ) || empty( $claims['email'] ) || empty( $claims['to'] ) ) {
		return new WP_Error( 'malformed', 'Malformed sign-in link.' );
	}
	return $claims;
}

/** Only pages inside WP admin, so the link can't send anyone elsewhere. */
function pronuvia_sso_is_admin_path( $path ) {
	return is_string( $path )
		&& preg_match( '#^/wp-admin/[\w\-./?=&%]*$#', $path )
		&& strpos( $path, '..' ) === false
		&& strpos( $path, '//' ) === false;
}

function pronuvia_sso_stop( $message, $status = 403 ) {
	wp_die(
		esc_html( $message ),
		esc_html__( 'Pronuvia sign-in' ),
		array( 'response' => $status, 'back_link' => false )
	);
}

function pronuvia_sso_handle() {
	if ( ! isset( $_GET['pronuvia_sso'] ) ) {
		return;
	}
	nocache_headers();

	if ( ! defined( 'PRONUVIA_SSO_SECRET' ) || strlen( PRONUVIA_SSO_SECRET ) < 32 ) {
		pronuvia_sso_stop( 'Pronuvia sign-in is not set up on this site (PRONUVIA_SSO_SECRET).', 500 );
	}

	$claims = pronuvia_sso_verify( sanitize_text_field( wp_unslash( $_GET['pronuvia_sso'] ) ), PRONUVIA_SSO_SECRET );
	if ( is_wp_error( $claims ) ) {
		pronuvia_sso_stop( $claims->get_error_message() );
	}
	if ( ! pronuvia_sso_is_admin_path( $claims['to'] ) ) {
		pronuvia_sso_stop( 'This sign-in link points outside WP admin.' );
	}

	// Each link works once
	$used_key = 'pronuvia_sso_' . md5( (string) $claims['jti'] );
	if ( get_transient( $used_key ) ) {
		pronuvia_sso_stop( 'This sign-in link was already used. Open it again from the Pronuvia dashboard.' );
	}
	set_transient( $used_key, 1, 5 * MINUTE_IN_SECONDS );

	$user = defined( 'PRONUVIA_SSO_USER' ) && PRONUVIA_SSO_USER
		? get_user_by( 'login', PRONUVIA_SSO_USER )
		: get_user_by( 'email', sanitize_email( $claims['email'] ) );
	if ( ! $user ) {
		pronuvia_sso_stop( 'No WordPress user has the email of this Pronuvia admin.' );
	}
	if ( ! user_can( $user, 'manage_options' ) && ! user_can( $user, 'manage_woocommerce' ) ) {
		pronuvia_sso_stop( 'This WordPress user is not an administrator or shop manager.' );
	}

	wp_clear_auth_cookie();
	wp_set_current_user( $user->ID );
	wp_set_auth_cookie( $user->ID, false, is_ssl() );
	do_action( 'wp_login', $user->user_login, $user );

	wp_safe_redirect( site_url( $claims['to'] ) );
	exit;
}
add_action( 'init', 'pronuvia_sso_handle', 1 );

// ── Doctors and Medical Reps: logged in here → signed in on the portal ───────

const PRONUVIA_PORTAL_AUDIENCE = 'pronuvia-portal-sso';

function pronuvia_portal_on() {
	return defined( 'PRONUVIA_SSO_SECRET' ) && strlen( (string) PRONUVIA_SSO_SECRET ) >= 32
		&& defined( 'PRONUVIA_APP_URL' ) && '' !== (string) PRONUVIA_APP_URL;
}

/** The portal account of a WordPress user, or null (staff, not linked, not approved). */
function pronuvia_portal_account( $user ) {
	if ( ! $user || ! $user->ID || user_can( $user, 'manage_options' ) || user_can( $user, 'manage_woocommerce' ) ) {
		return null;
	}
	$id   = (string) get_user_meta( $user->ID, 'pronuvia_user_id', true );
	$role = (string) get_user_meta( $user->ID, 'pronuvia_role', true );
	if ( ! preg_match( '/^[a-f0-9]{24}$/i', $id ) || ! in_array( $role, array( 'SALES_REP', 'PHYSICIAN' ), true ) ) {
		return null;
	}
	// A doctor waiting for approval stays here (the MLM plugin says it is under review)
	if ( 'PHYSICIAN' === $role && 'yes' !== get_user_meta( $user->ID, 'is_admin_approved', true ) ) {
		return null;
	}
	return array( 'id' => $id, 'role' => $role );
}

function pronuvia_sso_b64url( $data ) {
	return rtrim( strtr( base64_encode( $data ), '+/', '-_' ), '=' );
}

/** The portal address that signs this user in there. */
function pronuvia_portal_link( $user, $account ) {
	$now     = time();
	$h64     = pronuvia_sso_b64url( wp_json_encode( array( 'alg' => 'HS256', 'typ' => 'JWT' ) ) );
	$p64     = pronuvia_sso_b64url( wp_json_encode( array(
		'aud'   => PRONUVIA_PORTAL_AUDIENCE,
		'sub'   => $account['id'],
		'role'  => $account['role'],
		'wp'    => (int) $user->ID,
		'email' => $user->user_email,
		'iat'   => $now,
		'exp'   => $now + 60,
		'jti'   => wp_generate_uuid4(),
	) ) );
	$sig     = pronuvia_sso_b64url( hash_hmac( 'sha256', $h64 . '.' . $p64, (string) PRONUVIA_SSO_SECRET, true ) );
	return untrailingslashit( (string) PRONUVIA_APP_URL ) . '/api/auth/wp-sso?token=' . rawurlencode( $h64 . '.' . $p64 . '.' . $sig );
}

/** Where a fresh login goes: our own address, which makes the token at that moment. */
function pronuvia_portal_handoff_url() {
	return add_query_arg( 'pronuvia_portal', '1', home_url( '/' ) );
}

function pronuvia_portal_go( $user ) {
	$account = pronuvia_portal_on() ? pronuvia_portal_account( $user ) : null;
	if ( ! $account ) {
		return false;
	}
	nocache_headers();
	wp_redirect( pronuvia_portal_link( $user, $account ) ); // the portal's own address, from wp-config.php
	exit;
}

// After a login on wp-login.php or WooCommerce's My Account
add_filter( 'login_redirect', 'pronuvia_portal_login_redirect', 99, 3 );
function pronuvia_portal_login_redirect( $to, $requested, $user ) {
	return ( ! is_wp_error( $user ) && pronuvia_portal_on() && pronuvia_portal_account( $user ) ) ? pronuvia_portal_handoff_url() : $to;
}
add_filter( 'woocommerce_login_redirect', 'pronuvia_portal_woo_redirect', 99, 2 );
function pronuvia_portal_woo_redirect( $to, $user ) {
	return ( pronuvia_portal_on() && pronuvia_portal_account( $user ) ) ? pronuvia_portal_handoff_url() : $to;
}

// ?pronuvia_portal=1
add_action( 'init', 'pronuvia_portal_handle', 2 );
function pronuvia_portal_handle() {
	if ( ! isset( $_GET['pronuvia_portal'] ) || ! pronuvia_portal_on() ) {
		return;
	}
	if ( ! is_user_logged_in() ) {
		wp_safe_redirect( wp_login_url( pronuvia_portal_handoff_url() ) );
		exit;
	}
	pronuvia_portal_go( wp_get_current_user() );
	wp_safe_redirect( home_url( '/' ) ); // staff or not linked: this site's home page
	exit;
}

// The MLM Account Manager (its dashboard and login form) and My Account
add_action( 'template_redirect', 'pronuvia_portal_pages', 1 );
function pronuvia_portal_pages() {
	if ( ! is_user_logged_in() || ! pronuvia_portal_on() ) {
		return;
	}
	$post    = get_post();
	$content = ( is_singular() && $post ) ? (string) $post->post_content : '';
	$mlm     = '' !== $content && ( has_shortcode( $content, 'rep_manager' ) || has_shortcode( $content, 'cf_login_form' ) );
	$account = function_exists( 'is_account_page' ) && is_account_page() && ! is_wc_endpoint_url( 'customer-logout' );
	if ( $mlm || $account ) {
		pronuvia_portal_go( wp_get_current_user() );
	}
}
