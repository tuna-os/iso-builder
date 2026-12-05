using Xunit;

namespace TunaOS.MediaWriter.Core.Tests;

public class LaunchLinkTests
{
    [Theory]
    [InlineData("yellowfin:gnome:linux/amd64")]
    [InlineData("albacore:gnome-hwe:linux/amd64/v2")]
    [InlineData("flounder-sid:xfce:linux/arm64")]
    public void ValidTargetIds(string id) => Assert.Equal(id, LaunchLink.TargetId(id));

    [Theory]
    [InlineData("")]
    [InlineData("yellowfin")]
    [InlineData("yellowfin:gnome")]
    [InlineData("yellowfin:gnome:linux")]
    [InlineData("Yellowfin:gnome:linux/amd64")]
    [InlineData("yellowfin:gnome:linux/amd64 ")]
    [InlineData("yellowfin:gnome:linux/amd64\n")]
    [InlineData("--fake-helper")]
    [InlineData("../../etc:passwd:linux/amd64")]
    [InlineData("a:b:c/d:e")]
    public void InvalidTargetIds(string id) =>
        Assert.Equal(LinkFailure.InvalidTargetId, Assert.Throws<LaunchLinkException>(() => LaunchLink.TargetId(id)).Failure);

    [Theory]
    [InlineData("tunaos-media-writer://build?target=yellowfin%3Agnome%3Alinux%2Famd64", "yellowfin:gnome:linux/amd64")]
    [InlineData("tunaos-media-writer://build?target=albacore%3Agnome-hwe%3Alinux%2Famd64%2Fv2", "albacore:gnome-hwe:linux/amd64/v2")]
    [InlineData("tunaos-media-writer://build?target=yellowfin:gnome:linux/amd64", "yellowfin:gnome:linux/amd64")]
    // Some browsers add a slash before the query.
    [InlineData("tunaos-media-writer://build/?target=yellowfin%3Agnome%3Alinux%2Famd64", "yellowfin:gnome:linux/amd64")]
    [InlineData("TUNAOS-MEDIA-WRITER://BUILD?target=yellowfin%3Agnome%3Alinux%2Famd64", "yellowfin:gnome:linux/amd64")]
    public void UrlEncodedAndPlainLinks(string link, string expected) => Assert.Equal(expected, LaunchLink.TargetIdFromUri(link));

    [Theory]
    [InlineData("https://iso.tunaos.org/?target=yellowfin%3Agnome%3Alinux%2Famd64", LinkFailure.NotALink)]
    [InlineData(@"C:\Users\u\Downloads\build-request.json", LinkFailure.NotALink)]
    [InlineData("not a link", LinkFailure.NotALink)]
    [InlineData("tunaos-media-writer://write?target=yellowfin%3Agnome%3Alinux%2Famd64", LinkFailure.UnknownAction)]
    [InlineData("tunaos-media-writer://build/extra?target=yellowfin%3Agnome%3Alinux%2Famd64", LinkFailure.UnknownAction)]
    [InlineData("tunaos-media-writer://build", LinkFailure.MissingTarget)]
    [InlineData("tunaos-media-writer://build?target=", LinkFailure.MissingTarget)]
    [InlineData("tunaos-media-writer://build?target=a%3Ab%3Alinux%2Famd64&target=c%3Ad%3Alinux%2Famd64", LinkFailure.MissingTarget)]
    [InlineData("tunaos-media-writer://build?target=not-a-target", LinkFailure.InvalidTargetId)]
    [InlineData("tunaos-media-writer://build?target=yellowfin%3Agnome%3Alinux%2Famd64%0A", LinkFailure.InvalidTargetId)]
    public void RefusedLinks(string link, LinkFailure expected) =>
        Assert.Equal(expected, Assert.Throws<LaunchLinkException>(() => LaunchLink.TargetIdFromUri(link)).Failure);

    [Theory]
    [InlineData("tunaos-media-writer://build?target=x", true)]
    [InlineData("TUNAOS-MEDIA-WRITER:build", true)]
    [InlineData("--target", false)]
    [InlineData(@"C:\smoke", false)]
    public void RecognisesLinkArguments(string arg, bool expected) => Assert.Equal(expected, LaunchLink.IsLink(arg));

    // Windows replaces "%1" in the protocol command with the link as received. A double quote
    // in the link ends the argument, and the rest of the link arrives as more arguments.
    [Theory]
    [InlineData("tunaos-media-writer://build?target=x")]
    [InlineData("TUNAOS-MEDIA-WRITER:")]
    [InlineData(" tunaos-media-writer://build?target=x")]
    public void LinkLaunchTakesNoSwitches(string link)
    {
        string[] injected = ["--fake-helper", @"\\host\share\helper.exe", "--no-elevate", "--smoke", @"C:\Users\u\Desktop", "--smoke-scenario", "launch", "--target", "a:b:linux/amd64"];
        Assert.Equal([link.TrimStart()], LaunchLink.TrustedArguments([link, .. injected]));
        Assert.Equal([link.TrimStart()], LaunchLink.TrustedArguments([link]));
    }

    // CI and development put the switches first and the link last (smoke/run-ui-smoke.ps1).
    [Fact]
    public void OtherLaunchesKeepTheirArguments()
    {
        string[] smoke = ["--smoke", @"C:\smoke", "--smoke-scenario", "link", "--fake-helper", @"C:\fake-helper.ps1", "tunaos-media-writer://build?target=x"];
        Assert.Same(smoke, LaunchLink.TrustedArguments(smoke));
        string[] target = ["--target", "yellowfin:gnome:linux/amd64"];
        Assert.Same(target, LaunchLink.TrustedArguments(target));
        Assert.Empty(LaunchLink.TrustedArguments([]));
    }

    private const string CellLink = "tunaos-media-writer://build?target=yellowfin%3Agnome%3Alinux%2Famd64&cell=";

    [Theory]
    [InlineData("ghcr.io%2Ftuna-os%2Fyellowfin-installer%3Agnome", "ghcr.io/tuna-os/yellowfin-installer:gnome")]
    [InlineData("ghcr.io/tuna-os/yellowfin-installer", "ghcr.io/tuna-os/yellowfin-installer")]
    [InlineData("ghcr.io/tuna-os/installer/yellowfin__gnome:10.2", "ghcr.io/tuna-os/installer/yellowfin__gnome:10.2")]
    public void CellInTheTunaOSNamespace(string cell, string expected)
    {
        var (got, digest) = LaunchLink.CellAndDigestFromUri(CellLink + cell);
        Assert.Equal(expected, got);
        Assert.Equal("", digest);
    }

    // A link picks the image the app fetches under the catalog's name for the target.
    // Only the namespace TunaOS CI publishes to is accepted.
    [Theory]
    [InlineData("registry.example/tuna-os/yellowfin-installer:gnome")]
    [InlineData("ghcr.io/someone-else/yellowfin-installer:gnome")]
    [InlineData("ghcr.io/tuna-os-fork/yellowfin-installer:gnome")]
    [InlineData("ghcr.io.example/tuna-os/yellowfin-installer:gnome")]
    [InlineData("ghcr.io/Tuna-OS/yellowfin-installer")]
    [InlineData("https://ghcr.io/tuna-os/yellowfin-installer")]
    [InlineData("/var/tmp/layout")]
    [InlineData("layout")]
    [InlineData("--layout-name=x")]
    [InlineData("-h")]
    public void CellOutsideTheTunaOSNamespace(string cell) =>
        Assert.Equal(
            LinkFailure.InvalidCell,
            Assert.Throws<LaunchLinkException>(() => LaunchLink.CellAndDigestFromUri(CellLink + cell)).Failure);
}
