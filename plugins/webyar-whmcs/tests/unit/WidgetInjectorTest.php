<?php

use PHPUnit\Framework\TestCase;
use WebYar\Whmcs\Settings;
use WebYar\Whmcs\WidgetInjector;
use WHMCS\Authentication\CurrentUser;

final class WidgetInjectorTest extends TestCase
{
    protected function setUp(): void
    {
        WhmcsDb::boot();
        WhmcsDb::seed();
        $_SESSION = array();
        CurrentUser::$state = array('user' => null, 'client' => null, 'masquerading' => false);
    }

    private function attr($html, $name)
    {
        if (!preg_match('/s\.setAttribute\("' . preg_quote($name, '/') . '", "([^"]*)"\)/', $html, $m)) {
            return null;
        }
        return json_decode('"' . $m[1] . '"');
    }

    public function test_guest_gets_the_widget_without_any_identity(): void
    {
        $html = WidgetInjector::render(array());
        $this->assertStringContainsString('https://app.webyar.test/widget/loader.js', $html);
        $this->assertSame(WhmcsDb::WORKSPACE, $this->attr($html, 'data-workspace-id'));
        $this->assertSame('anon', $this->attr($html, 'data-commerce-subject'));
        $this->assertNull($this->attr($html, 'data-commerce-assertion'));
        $this->assertStringContainsString('window.__gs_loader_injected', $html, 'never injected twice');
    }

    public function test_logged_in_user_gets_a_signed_short_lived_assertion(): void
    {
        CurrentUser::$state['user'] = (object) array('id' => 1, 'email' => 'alice@example.com', 'fullName' => 'Alice <b>Example</b>');
        CurrentUser::$state['client'] = (object) array('id' => 10);
        $html = WidgetInjector::render(array());
        $assertion = $this->attr($html, 'data-commerce-assertion');
        $this->assertNotNull($assertion);
        list($prefix, $body, $sig) = explode('.', $assertion);
        $this->assertSame('whmcs1', $prefix);
        $this->assertSame(hash_hmac('sha256', 'whmcs1.' . $body, WhmcsDb::SECRET), $sig);
        $payload = json_decode(base64_decode(strtr($body, '-_', '+/')), true);
        $this->assertSame('1', $payload['uid']);
        $this->assertSame('10', $payload['cid']);
        $this->assertSame(300, $payload['exp'] - $payload['iat']);
        $this->assertSame('alice@example.com', $payload['email']);
        $this->assertSame('Alice Example', $payload['name'], 'markup stripped from the name');
        $this->assertSame('u' . $payload['sub'], $this->attr($html, 'data-commerce-subject'));
        $this->assertNotEmpty($this->attr($html, 'data-commerce-binding'));
        $this->assertStringNotContainsString(WhmcsDb::SECRET, $html);
    }

    public function test_contact_details_can_be_withheld(): void
    {
        Settings::set('share_contact', '0');
        CurrentUser::$state['user'] = (object) array('id' => 1, 'email' => 'alice@example.com', 'fullName' => 'Alice');
        CurrentUser::$state['client'] = (object) array('id' => 10);
        $assertion = $this->attr(WidgetInjector::render(array()), 'data-commerce-assertion');
        $payload = json_decode(base64_decode(strtr(explode('.', $assertion)[1], '-_', '+/')), true);
        $this->assertArrayNotHasKey('email', $payload);
        $this->assertArrayNotHasKey('name', $payload);
    }

    /** The assertion's payload for a signed-in user with these model attributes. */
    private function payloadFor($user): array
    {
        CurrentUser::$state['user'] = $user;
        CurrentUser::$state['client'] = (object) array('id' => 10);
        $assertion = $this->attr(WidgetInjector::render(array()), 'data-commerce-assertion');
        return json_decode(base64_decode(strtr(explode('.', $assertion)[1], '-_', '+/')), true);
    }

    public function test_the_address_is_called_verified_only_when_whmcs_says_so(): void
    {
        $user = array('id' => 1, 'email' => 'alice@example.com', 'fullName' => 'Alice');
        foreach (array(null, '', '0000-00-00 00:00:00', '-0001-11-30 00:00:00') as $never) {
            $payload = $this->payloadFor((object) ($user + array('email_verified_at' => $never)));
            $this->assertSame('alice@example.com', $payload['email'], 'the team still sees the address');
            $this->assertArrayNotHasKey('email_verified', $payload, var_export($never, true));
        }
        $this->assertArrayNotHasKey('email_verified', $this->payloadFor((object) $user), 'a WHMCS that does not say');

        $payload = $this->payloadFor((object) ($user + array('email_verified_at' => '2026-05-04 10:11:12')));
        $this->assertSame('alice@example.com', $payload['email']);
        $this->assertTrue($payload['email_verified']);
    }

    public function test_the_user_model_may_answer_for_itself(): void
    {
        $this->assertTrue($this->payloadFor(new WhmcsUserFake(true))['email_verified']);
        $this->assertArrayNotHasKey('email_verified', $this->payloadFor(new WhmcsUserFake(false)));
    }

    public function test_nothing_is_said_about_an_address_that_is_not_sent(): void
    {
        Settings::set('share_contact', '0');
        $payload = $this->payloadFor((object) array('id' => 1, 'email' => 'alice@example.com', 'fullName' => 'Alice', 'email_verified_at' => '2026-05-04 10:11:12'));
        $this->assertArrayNotHasKey('email_verified', $payload);
        Settings::set('share_contact', '1');
        $payload = $this->payloadFor((object) array('id' => 1, 'email' => 'not an address', 'fullName' => 'Alice', 'email_verified_at' => '2026-05-04 10:11:12'));
        $this->assertArrayNotHasKey('email', $payload);
        $this->assertArrayNotHasKey('email_verified', $payload);
    }

    public function test_a_long_name_stays_within_what_the_platform_accepts(): void
    {
        $payload = $this->payloadFor((object) array('id' => 1, 'email' => 'alice@example.com', 'fullName' => str_repeat('نام ', 60)));
        $this->assertSame(120, mb_strlen($payload['name'], 'UTF-8'));
        $this->assertSame(str_repeat('n', 119), $this->payloadFor((object) array('id' => 1, 'fullName' => str_repeat('n', 119)))['name']);
    }

    public function test_an_admin_logged_in_as_the_client_is_not_introduced_as_them(): void
    {
        CurrentUser::$state = array('user' => (object) array('id' => 1, 'email' => 'a@b.c', 'fullName' => 'A'), 'client' => (object) array('id' => 10), 'masquerading' => true);
        $this->assertNull($this->attr(WidgetInjector::render(array()), 'data-commerce-assertion'));
    }

    public function test_disabled_or_unconnected_renders_nothing(): void
    {
        Settings::set('auto_widget', '0');
        $this->assertSame('', WidgetInjector::render(array()));
        Settings::set('auto_widget', '1');
        Settings::delete('credential');
        $this->assertSame('', WidgetInjector::render(array()));
    }

    public function test_attribute_values_cannot_break_out_of_the_script(): void
    {
        $html = WidgetInjector::script('https://x/loader.js', 'ws"</script><script>alert(1)</script>', 'https://api', array('data-x' => "</script>'\""));
        $this->assertStringNotContainsString('</script><script>', $html);
        $this->assertSame(1, substr_count($html, '</script>'));
    }
}

/** A WHMCS User model that answers emailVerified() itself. */
final class WhmcsUserFake
{
    public $id = 1;
    public $email = 'alice@example.com';
    public $fullName = 'Alice';
    private $verified;

    public function __construct($verified)
    {
        $this->verified = $verified;
    }

    public function emailVerified()
    {
        return $this->verified;
    }
}
