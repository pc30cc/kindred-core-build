<?php

use PHPUnit\Framework\TestCase;
use WebYar\Whmcs\Text;

/** What Text::clean() makes of the HTML merchants and staff write: words keep the breaks the page shows. */
final class TextTest extends TestCase
{
    /** @dataProvider markup */
    public function test_text_reads_as_the_page_shows_it($html, $expected): void
    {
        $this->assertSame($expected, Text::clean($html, 300));
    }

    public function markup(): array
    {
        return array(
            'line breaks' => array('CPU Cores: 2<br>4 GB RAM<br />Disk: 10<BR/>20 Emails', 'CPU Cores: 2 4 GB RAM Disk: 10 20 Emails'),
            'list' => array('<ul><li>2 GB RAM</li><li>4 CPU</li></ul>', '2 GB RAM 4 CPU'),
            'table' => array('<table><tr><td>RAM</td><td>4 GB</td></tr><tr><td>CPU</td><td>2</td></tr></table>', 'RAM 4 GB CPU 2'),
            'paragraphs and headings' => array('<h3>پلن طلایی</h3><p>۲ هسته</p><div class="x">۴ گیگابایت</div>', 'پلن طلایی ۲ هسته ۴ گیگابایت'),
            'markup inside a word' => array('<b>W</b>eb 10<sup>th</sup> <span style="color:red">4</span>GB', 'Web 10th 4GB'),
            'comment' => array('Pro<!-- 2024 -->Plan', 'ProPlan'),
            'less than' => array('latency <10ms guaranteed, load <= 80%, a < b', 'latency <10ms guaranteed, load <= 80%, a < b'),
            'less than beside tags' => array('<p>ping <5ms</p><p>99.9% uptime</p>', 'ping <5ms 99.9% uptime'),
            'entities' => array('Tom &amp; Jerry &lt;3<br>ok', 'Tom & Jerry <3 ok'),
            'nothing but markup' => array('<p><br></p>', null),
        );
    }

    public function test_length_is_bounded(): void
    {
        $this->assertSame('aaaaa…', Text::clean(str_repeat('a', 9), 5));
        $this->assertNull(Text::clean(null, 5));
    }
}
