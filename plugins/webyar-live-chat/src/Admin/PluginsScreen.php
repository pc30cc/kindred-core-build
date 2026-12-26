<?php
namespace WebYar\LiveChat\Admin;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** The plugin's row on Plugins → Installed Plugins: a Settings link, and the logo. */
final class PluginsScreen {

	public function register(): void {
		add_filter( 'plugin_action_links_' . plugin_basename( WEBYAR_LIVE_CHAT_FILE ), array( $this, 'links' ) );
		add_action( 'admin_enqueue_scripts', array( $this, 'logo' ) );
	}

	/**
	 * @param mixed $links The row's links.
	 * @return mixed
	 */
	public function links( $links ) {
		if ( is_array( $links ) && current_user_can( 'manage_options' ) ) {
			array_unshift( $links, sprintf( '<a href="%s">%s</a>', esc_url( Page::url() ), esc_html__( 'Settings', 'webyar-live-chat' ) ) );
		}
		return $links;
	}

	/** @param mixed $hook The admin page being shown. */
	public function logo( $hook ): void {
		if ( 'plugins.php' !== $hook ) {
			return;
		}
		$css = sprintf(
			'.plugins tr[data-plugin="%s"] .plugin-title strong::before{content:"";display:inline-block;width:28px;height:28px;margin-inline-end:9px;vertical-align:middle;border-radius:7px;background:url("%s") center/cover}',
			esc_attr( plugin_basename( WEBYAR_LIVE_CHAT_FILE ) ),
			esc_url( WEBYAR_LIVE_CHAT_URL . 'assets/icon-256x256.png' )
		);
		wp_register_style( 'webyar-live-chat-row', false, array(), WEBYAR_LIVE_CHAT_VERSION );
		wp_enqueue_style( 'webyar-live-chat-row' );
		wp_add_inline_style( 'webyar-live-chat-row', $css );
	}
}
