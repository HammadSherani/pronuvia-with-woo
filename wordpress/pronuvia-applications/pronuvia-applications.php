<?php
/**
 * Plugin Name: Pronuvia Applications
 * Description: Keeps doctors the same in WordPress and the Pronuvia portal. A sign-up on the portal appears here in Account Manager > New Applications with its fields and consents; the password, referral code, commission rates and "Enable Account" set here are sent to the portal.
 * Version:     1.1.0
 * Author:      Pronuvia
 * Requires PHP: 7.4
 *
 * Does nothing at all until both are set in wp-config.php:
 *   define( 'PRONUVIA_APPLICATIONS_KEY', '…' );  at least 32 characters, the
 *                                                same as WP_APPLICATIONS_KEY on Vercel
 *   define( 'PRONUVIA_APP_URL', 'https://…' );   the portal's address
 *
 * Portal → WordPress: POST /wp-json/pronuvia/v1/doctors (key in the
 * X-Pronuvia-Applications-Key header) creates the doctor's account, waiting
 * for approval, or brings an existing one up to date.
 *
 * WordPress → portal: a change of one of these is sent at the end of the
 * request, signed with the key, to /api/woo/doctor-events:
 *   com_lev_0 (doctor %), com_lev_1 (rep %), parent_user (referral code),
 *   is_admin_approved = yes (Enable Account), and the password (its hash).
 * Only what changes is sent, never what was already there. A change waits in
 * user meta (_pronuvia_q_<field> = time in ms) until the portal has taken it:
 * it is tried again every 5 minutes and when the portal asks (…/doctors/flush).
 * On both sides the last change wins.
 *
 * The MLM plugin stays on for New Applications and Enable Account (Speed to
 * Lead uses them), but the portal does commission, payouts and their emails:
 *   - the MLM plugin no longer makes commission for new orders;
 *   - its "Your account has been approved" email is not sent (Speed to Lead
 *     sends the approval emails; needs WordPress 5.7+);
 *   - Account Manager's commission and payout pages (Commissions, Payouts
 *     History, Summary, Order Summary, Summary Payout, Top Earning Report)
 *     show a note instead, and their menu links are hidden.
 * The rest of the MLM plugin works as before.
 *
 * "Enable Account" (is_admin_approved = yes) also tells Make / Speed to Lead
 * (login2 snippet "PNV – Doctor enabled → Make webhook"). The portal writes
 * yes only for a doctor approved there since the sync was on; a doctor
 * approved long ago whose account lacks the field gets it without Make
 * hearing, or Speed to Lead would welcome them again.
 */

defined( 'ABSPATH' ) || exit;

const PRONUVIA_APP_META = array(
	'com_lev_0'         => 'commission',
	'com_lev_1'         => 'uplineCommission',
	'parent_user'       => 'rep',
	'is_admin_approved' => 'approval',
);
const PRONUVIA_APP_QUEUE = '_pronuvia_q_';
const PRONUVIA_APP_CRON  = 'pronuvia_applications_retry';

// Sign-up answers kept in WordPress. The first ones are the MLM plugin's own
// profile fields; the rest show in the "Pronuvia sign-up" box on the profile.
const PRONUVIA_APP_FIELDS = array(
	'license-number', 'user_url', 'address', 'address2', 'city', 'state', 'country', 'zip', 'phone_number',
	'office_contact', 'fax', 'practice-name', 'years-practice', 'field-specialty', 'question',
	'pnv_mobile_phone', 'pnv_credential', 'pnv_patients_per_month',
	'pnv_consent_professional', 'pnv_consent_account', 'pnv_consent_marketing', 'pnv_consent_date',
);

function pronuvia_app_on() {
	return defined( 'PRONUVIA_APPLICATIONS_KEY' ) && strlen( (string) PRONUVIA_APPLICATIONS_KEY ) >= 32
		&& defined( 'PRONUVIA_APP_URL' ) && '' !== (string) PRONUVIA_APP_URL;
}

function pronuvia_app_now() {
	return (int) floor( microtime( true ) * 1000 );
}

/** True while a change made by the portal is being saved: it is not sent back. */
function pronuvia_app_from_portal( $set = null ) {
	static $on = false;
	if ( null !== $set ) {
		$on = (bool) $set;
	}
	return $on;
}

function pronuvia_app_is_staff( $user ) {
	return user_can( $user, 'manage_options' ) || user_can( $user, 'manage_woocommerce' );
}

function pronuvia_app_is_rep( $user ) {
	return $user && (bool) array_intersect( array( 'mlm_medial_rep', 'mlm_sales_rep' ), (array) $user->roles );
}

/** A doctor, or an applicant without a role yet: not staff and not a Medical Rep. */
function pronuvia_app_is_doctor( $user ) {
	return $user && ! pronuvia_app_is_staff( $user ) && ! pronuvia_app_is_rep( $user );
}

// ── WordPress → portal ───────────────────────────────────────────────────────

/** Users with a change made in this request. */
function pronuvia_app_touched( $user_id = null ) {
	static $ids = array();
	if ( null !== $user_id ) {
		$ids[ $user_id ] = $user_id;
	}
	return $ids;
}

function pronuvia_app_queue( $user_id, $field ) {
	if ( ! pronuvia_app_on() || pronuvia_app_from_portal() || ! pronuvia_app_is_doctor( get_userdata( $user_id ) ) ) {
		return;
	}
	update_user_meta( $user_id, PRONUVIA_APP_QUEUE . $field, pronuvia_app_now() );
	pronuvia_app_touched( (int) $user_id );
}

add_action( 'added_user_meta', 'pronuvia_app_meta_changed', 10, 4 );
add_action( 'updated_user_meta', 'pronuvia_app_meta_changed', 10, 4 );
function pronuvia_app_meta_changed( $meta_id, $user_id, $key, $value ) {
	if ( ! isset( PRONUVIA_APP_META[ $key ] ) || ( 'is_admin_approved' === $key && 'yes' !== $value ) ) {
		return;
	}
	pronuvia_app_queue( $user_id, PRONUVIA_APP_META[ $key ] );
}
add_action( 'deleted_user_meta', 'pronuvia_app_meta_deleted', 10, 3 );
function pronuvia_app_meta_deleted( $meta_ids, $user_id, $key ) {
	if ( 'parent_user' === $key ) {
		pronuvia_app_queue( $user_id, 'rep' );
	}
}

// "Set New Password" on the profile, or a finished password reset. Not
// wp_set_password(): WordPress also calls that at login to renew the hash of
// the same password, which would bring an old password back to the portal.
add_action( 'profile_update', 'pronuvia_app_profile_update', 10, 2 );
function pronuvia_app_profile_update( $user_id, $old ) {
	$user = get_userdata( $user_id );
	if ( $user && $old && $old->user_pass !== $user->user_pass ) {
		pronuvia_app_queue( $user_id, 'password' );
	}
}
add_action( 'after_password_reset', 'pronuvia_app_password_reset' );
function pronuvia_app_password_reset( $user ) {
	pronuvia_app_queue( $user->ID, 'password' );
}

/** Sends one user's waiting changes; true when nothing is left to send. */
function pronuvia_app_send( $user_id ) {
	global $wpdb;
	wp_cache_delete( $user_id, 'user_meta' );
	clean_user_cache( $user_id );
	$user = get_userdata( $user_id );
	if ( ! $user ) {
		// Deleted: removing the referral code with the rest of the account queued it as a change
		$wpdb->query( $wpdb->prepare( "DELETE FROM {$wpdb->usermeta} WHERE user_id = %d AND meta_key LIKE %s", $user_id, $wpdb->esc_like( PRONUVIA_APP_QUEUE ) . '%' ) );
		return true;
	}
	$changes = array();
	$queued  = array();
	foreach ( array( 'commission', 'uplineCommission', 'rep', 'password', 'approval' ) as $field ) {
		$at = get_user_meta( $user_id, PRONUVIA_APP_QUEUE . $field, true );
		if ( '' === $at ) {
			continue;
		}
		$queued[ $field ] = $at;
		$change           = array( 'at' => (int) $at );
		if ( 'commission' === $field ) {
			$change['value'] = (string) get_user_meta( $user_id, 'com_lev_0', true );
		} elseif ( 'uplineCommission' === $field ) {
			$change['value'] = (string) get_user_meta( $user_id, 'com_lev_1', true );
		} elseif ( 'rep' === $field ) {
			$parent             = (int) get_user_meta( $user_id, 'parent_user', true );
			$change['wpUserId'] = $parent ? $parent : null;
			$change['isRep']    = $parent ? pronuvia_app_is_rep( get_userdata( $parent ) ) : false;
		} elseif ( 'password' === $field ) {
			$change['hash'] = $user->user_pass;
		}
		$changes[ $field ] = $change;
	}
	if ( ! $changes ) {
		return true;
	}

	$body = wp_json_encode(
		array(
			'wpUserId'   => (int) $user_id,
			'pronuviaId' => (string) get_user_meta( $user_id, 'pronuvia_user_id', true ),
			'email'      => $user->user_email,
			'changes'    => $changes,
		)
	);
	$ts   = (string) pronuvia_app_now();
	$res  = wp_remote_post(
		untrailingslashit( PRONUVIA_APP_URL ) . '/api/woo/doctor-events',
		array(
			'timeout' => 15,
			'headers' => array(
				'Content-Type'         => 'application/json',
				'X-Pronuvia-Timestamp' => $ts,
				'X-Pronuvia-Signature' => hash_hmac( 'sha256', $ts . '.' . $body, (string) PRONUVIA_APPLICATIONS_KEY ),
			),
			'body'    => $body,
		)
	);
	if ( is_wp_error( $res ) || 200 !== (int) wp_remote_retrieve_response_code( $res ) ) {
		$why = is_wp_error( $res ) ? $res->get_error_message() : 'HTTP ' . wp_remote_retrieve_response_code( $res );
		error_log( '[pronuvia-applications] user ' . $user_id . ' not sent, will try again: ' . $why );
		return false;
	}
	// Only what was sent: a change made meanwhile has a newer time and stays
	foreach ( $queued as $field => $at ) {
		delete_user_meta( $user_id, PRONUVIA_APP_QUEUE . $field, $at );
	}
	return true;
}

add_action( 'shutdown', 'pronuvia_app_shutdown' );
function pronuvia_app_shutdown() {
	$ids = pronuvia_app_touched();
	if ( ! $ids || ! pronuvia_app_on() ) {
		return;
	}
	if ( function_exists( 'fastcgi_finish_request' ) ) {
		fastcgi_finish_request(); // the page does not wait for the portal
	}
	foreach ( $ids as $id ) {
		pronuvia_app_send( $id );
	}
}

/** Everything still waiting (the portal did not answer). Stops at the first failure: the next run goes on. */
function pronuvia_app_flush() {
	global $wpdb;
	if ( ! pronuvia_app_on() ) {
		return array( 'sent' => 0, 'waiting' => 0 );
	}
	$ids  = $wpdb->get_col(
		$wpdb->prepare( "SELECT DISTINCT user_id FROM {$wpdb->usermeta} WHERE meta_key LIKE %s LIMIT 50", $wpdb->esc_like( PRONUVIA_APP_QUEUE ) . '%' )
	);
	$sent = 0;
	foreach ( $ids as $id ) {
		if ( ! pronuvia_app_send( (int) $id ) ) {
			break;
		}
		$sent++;
	}
	return array( 'sent' => $sent, 'waiting' => count( $ids ) - $sent );
}
add_action( PRONUVIA_APP_CRON, 'pronuvia_app_flush' );
add_filter( 'cron_schedules', 'pronuvia_app_schedules' );
function pronuvia_app_schedules( $s ) {
	$s['pronuvia_5min'] = array( 'interval' => 300, 'display' => 'Every 5 minutes (Pronuvia)' );
	return $s;
}
add_action( 'init', 'pronuvia_app_init' );
function pronuvia_app_init() {
	if ( ! pronuvia_app_on() ) {
		return;
	}
	if ( ! wp_next_scheduled( PRONUVIA_APP_CRON ) ) {
		wp_schedule_event( time() + 300, 'pronuvia_5min', PRONUVIA_APP_CRON );
	}
	// The portal makes the commission: the MLM plugin must not make it again
	remove_action( 'woocommerce_new_order', 'mlm_action_woocommerce_new_order', 20 );
}
register_deactivation_hook( __FILE__, 'pronuvia_app_deactivate' );
function pronuvia_app_deactivate() {
	wp_clear_scheduled_hook( PRONUVIA_APP_CRON );
}

// ── The MLM plugin: only what Speed to Lead needs ───────────────────────────

const PRONUVIA_APP_MLM_OFF = array( 'commissions', 'commissions_ap', 'commissions_payouts', 'summary', 'order_sum', 'summary_payout', 'top_earnings' );

// The email the MLM plugin sends on "Enable Account" (shortcodes/new_regs.php)
add_filter( 'pre_wp_mail', 'pronuvia_app_mlm_mail', -1000, 2 ); // before any mail plugin
function pronuvia_app_mlm_mail( $return, $atts ) {
	if ( null !== $return || ! pronuvia_app_on() || 'Your account has been approved' !== trim( (string) ( $atts['subject'] ?? '' ) ) ) {
		return $return;
	}
	error_log( '[pronuvia-applications] MLM "Your account has been approved" email not sent (Speed to Lead sends the approval emails)' );
	return true;
}

/** The Account Manager section asked for (?display=…) when it is a commission or payout one. */
function pronuvia_app_mlm_off_section() {
	$display = isset( $_GET['display'] ) ? sanitize_key( wp_unslash( $_GET['display'] ) ) : '';
	return in_array( $display, PRONUVIA_APP_MLM_OFF, true ) ? $display : '';
}

// The section is not run at all (its buttons send commission emails)
add_filter( 'pre_do_shortcode_tag', 'pronuvia_app_mlm_section', 10, 2 );
function pronuvia_app_mlm_section( $return, $tag ) {
	if ( 'rep_manager' !== $tag || ! pronuvia_app_on() || '' === pronuvia_app_mlm_off_section() ) {
		return $return;
	}
	$back = esc_url( remove_query_arg( array( 'display', 'uid', 'action' ) ) );
	$app  = esc_url( untrailingslashit( (string) PRONUVIA_APP_URL ) . '/admin/withdrawals' );
	return '<div class="suc_msg" style="padding:16px">Commission and payouts are now handled in the Pronuvia portal: '
		. '<a href="' . $app . '">Commission Payout</a>. <a href="' . $back . '">Back to Account Manager</a></div>';
}

add_action( 'wp_head', 'pronuvia_app_mlm_menu' );
function pronuvia_app_mlm_menu() {
	$post = get_post();
	if ( ! pronuvia_app_on() || ! is_singular() || ! $post || ! has_shortcode( (string) $post->post_content, 'rep_manager' ) ) {
		return;
	}
	$sel = array();
	foreach ( PRONUVIA_APP_MLM_OFF as $d ) {
		$sel[] = 'a[href*="display=' . $d . '"]';
	}
	echo '<style id="pronuvia-mlm-off">' . implode( ',', $sel ) . '{display:none!important}</style>' . "\n"; // fixed names only
}

// ── Portal → WordPress ───────────────────────────────────────────────────────

function pronuvia_app_key_ok( $request ) {
	if ( ! pronuvia_app_on() ) {
		return new WP_Error( 'pronuvia_app_off', 'PRONUVIA_APPLICATIONS_KEY and PRONUVIA_APP_URL are not set in wp-config.php.', array( 'status' => 503 ) );
	}
	$sent = (string) $request->get_header( 'x_pronuvia_applications_key' );
	if ( '' === $sent || ! hash_equals( (string) PRONUVIA_APPLICATIONS_KEY, $sent ) ) {
		return new WP_Error( 'pronuvia_app_forbidden', 'Wrong or missing key.', array( 'status' => 401 ) );
	}
	return true;
}

add_action( 'rest_api_init', 'pronuvia_app_routes' );
function pronuvia_app_routes() {
	register_rest_route( 'pronuvia/v1', '/doctors', array(
		'methods' => 'POST', 'callback' => 'pronuvia_app_save', 'permission_callback' => 'pronuvia_app_key_ok',
	) );
	register_rest_route( 'pronuvia/v1', '/doctors/flush', array(
		'methods' => 'POST', 'callback' => 'pronuvia_app_flush', 'permission_callback' => 'pronuvia_app_key_ok',
	) );
}

function pronuvia_app_doctor_role() {
	foreach ( array( 'mlm_doctor', 'doctor' ) as $role ) {
		if ( get_role( $role ) ) {
			return $role;
		}
	}
	return 'customer';
}

/** The account of a portal doctor: by its id, then the portal id saved on it, then the email. */
function pronuvia_app_find( $p ) {
	$user = ! empty( $p['wpUserId'] ) ? get_userdata( (int) $p['wpUserId'] ) : false;
	if ( ! $user ) {
		$found = get_users( array( 'meta_key' => 'pronuvia_user_id', 'meta_value' => $p['pronuviaId'], 'number' => 1 ) );
		$user  = $found ? $found[0] : get_user_by( 'email', $p['email'] );
	}
	return $user;
}

function pronuvia_app_save( $request ) {
	$p               = (array) $request->get_json_params();
	$p['pronuviaId'] = (string) ( $p['pronuviaId'] ?? '' );
	$p['email']      = sanitize_email( (string) ( $p['email'] ?? '' ) );
	if ( ! preg_match( '/^[a-f0-9]{24}$/i', $p['pronuviaId'] ) || ! is_email( $p['email'] ) ) {
		return new WP_Error( 'pronuvia_app_invalid', 'pronuviaId and email are required.', array( 'status' => 400 ) );
	}
	$approved = ! empty( $p['approved'] );

	pronuvia_app_from_portal( true );
	try {
		$user    = pronuvia_app_find( $p );
		$created = false;
		if ( ! $user ) {
			$username = sanitize_user( strtolower( trim( (string) ( $p['username'] ?? '' ) ) ), true );
			foreach ( array( $username, sanitize_user( strtolower( $p['email'] ), true ), 'pronuvia-physician-' . $p['pronuviaId'] ) as $try ) {
				$username = $try;
				if ( strlen( $try ) >= 3 && strlen( $try ) <= 60 && ! username_exists( $try ) ) {
					break;
				}
			}
			$id = wp_insert_user( array(
				'user_login' => $username,
				'user_email' => $p['email'],
				'user_pass'  => wp_generate_password( 32, true, true ),
				'first_name' => sanitize_text_field( (string) ( $p['firstName'] ?? '' ) ),
				'last_name'  => sanitize_text_field( (string) ( $p['lastName'] ?? '' ) ),
				'role'       => pronuvia_app_doctor_role(),
			) );
			if ( is_wp_error( $id ) ) {
				// Two requests at once: the other one has just made it
				$user = get_user_by( 'email', $p['email'] );
				if ( ! $user ) {
					return new WP_Error( 'pronuvia_app_create', $id->get_error_message(), array( 'status' => 500 ) );
				}
			} else {
				$created = true;
				$user    = get_userdata( $id );
			}
		}
		$id    = (int) $user->ID;
		$owner = (string) get_user_meta( $id, 'pronuvia_user_id', true );
		if ( ! pronuvia_app_is_doctor( $user ) || ( '' !== $owner && $owner !== $p['pronuviaId'] ) ) {
			return new WP_Error( 'pronuvia_app_taken', 'The WordPress account #' . $id . ' with this email belongs to someone else.', array( 'status' => 409 ) );
		}

		if ( ! empty( $p['username'] ) ) {
			update_user_meta( $id, 'pronuvia_login_id', sanitize_user( strtolower( (string) $p['username'] ), true ) );
		}
		update_user_meta( $id, 'pronuvia_user_id', $p['pronuviaId'] );
		update_user_meta( $id, 'pronuvia_role', 'PHYSICIAN' );

		// Sign-up answers: only where WordPress has none, never over an edit made here
		$fields = (array) ( $p['fields'] ?? array() );
		foreach ( PRONUVIA_APP_FIELDS as $key ) {
			$value = isset( $fields[ $key ] ) ? sanitize_text_field( (string) $fields[ $key ] ) : '';
			if ( '' !== $value && '' === (string) get_user_meta( $id, $key, true ) ) {
				update_user_meta( $id, $key, $value );
			}
		}

		// Rates, rep and approval: the last change wins
		$m     = (array) ( $p['managed'] ?? array() );
		$wants = function ( $field, $key ) use ( $m, $id ) {
			$c = (array) ( $m[ $field ] ?? array() );
			if ( ! array_key_exists( 'value', $c ) ) {
				return false;
			}
			$queued = (int) get_user_meta( $id, PRONUVIA_APP_QUEUE . $field, true );
			return ! metadata_exists( 'user', $id, $key ) || ( ! empty( $c['at'] ) && (int) $c['at'] >= $queued );
		};
		if ( $wants( 'commission', 'com_lev_0' ) ) {
			update_user_meta( $id, 'com_lev_0', (string) (float) $m['commission']['value'] );
		}
		if ( $wants( 'uplineCommission', 'com_lev_1' ) ) {
			update_user_meta( $id, 'com_lev_1', (string) (float) $m['uplineCommission']['value'] );
		}
		if ( $wants( 'rep', 'parent_user' ) ) {
			$rep = (int) $m['rep']['value'];
			if ( $rep ) {
				update_user_meta( $id, 'parent_user', $rep );
			} else {
				delete_user_meta( $id, 'parent_user' );
			}
		}
		if ( $approved && 'yes' !== get_user_meta( $id, 'is_admin_approved', true ) ) {
			$approved_now = ! empty( $p['approvedAt'] );
			if ( ! $approved_now ) {
				pronuvia_app_make_hook( false );
			}
			update_user_meta( $id, 'is_admin_approved', 'yes' );
			if ( ! $approved_now ) {
				pronuvia_app_make_hook( true );
			}
		} elseif ( ! metadata_exists( 'user', $id, 'is_admin_approved' ) ) {
			update_user_meta( $id, 'is_admin_approved', 'no' );
		}
		return rest_ensure_response( array( 'wpUserId' => $id, 'created' => $created ) );
	} finally {
		pronuvia_app_from_portal( false );
	}
}

/** Switches login2's "doctor enabled → Make" snippet off and on again around one write. */
function pronuvia_app_make_hook( $on ) {
	$fn = 'pnv_rsl_doctor_enabled_notify';
	if ( ! function_exists( $fn ) ) {
		return;
	}
	foreach ( array( 'added_user_meta', 'updated_user_meta' ) as $hook ) {
		if ( $on ) {
			add_action( $hook, $fn, 10, 4 );
		} else {
			remove_action( $hook, $fn, 10 );
		}
	}
}

// ── The doctor's profile page in WP admin ────────────────────────────────────

add_action( 'edit_user_profile', 'pronuvia_app_profile_box', 20 );
function pronuvia_app_profile_box( $user ) {
	$rows = array(
		'pnv_mobile_phone'         => 'Mobile phone',
		'pnv_credential'           => 'Credential',
		'pnv_patients_per_month'   => 'Patients per month',
		'pnv_consent_professional' => 'Licensed professional + Practitioner Terms',
		'pnv_consent_account'      => 'Account and order messages',
		'pnv_consent_marketing'    => 'Marketing messages',
		'pnv_consent_date'         => 'Consent date (sign-up)',
	);
	$html = '';
	foreach ( $rows as $key => $label ) {
		$value = (string) get_user_meta( $user->ID, $key, true );
		if ( '' !== $value ) {
			$html .= '<tr><th>' . esc_html( $label ) . '</th><td>' . esc_html( $value ) . '</td></tr>';
		}
	}
	if ( '' !== $html ) {
		echo '<h2>Pronuvia sign-up</h2><table class="form-table">' . $html . '</table>'; // escaped above
	}
}
