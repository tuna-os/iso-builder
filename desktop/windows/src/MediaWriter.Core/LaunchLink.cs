using System.Text.RegularExpressions;

namespace TunaOS.MediaWriter.Core;

/// <summary>Why <see cref="LaunchLink"/> refused a value.</summary>
public enum LinkFailure
{
    NotALink,
    UnknownAction,
    MissingTarget,
    InvalidTargetId,
    InvalidCell,
    InvalidDigest,
}

public sealed class LaunchLinkException(LinkFailure failure, string value)
    : FormatException($"{failure}: {value}")
{
    public LinkFailure Failure { get; } = failure;
}

/// <summary>
/// Links from iso.tunaos.org that open the app on a catalog target (desktop/PROTOCOL.md,
/// "Opening the app on a target"):
/// <c>TunaOSMediaWriter.exe --target yellowfin:gnome:linux/amd64</c> and
/// <c>tunaos-media-writer://build?target=yellowfin%3Agnome%3Alinux%2Famd64</c>, which the
/// MSI registers as a URL protocol whose command passes the link as the only argument.
/// Only the form is checked here; whether the catalog offers the target is
/// <see cref="MediaWriterFlow.OpenTarget"/>'s decision.
/// </summary>
public static partial class LaunchLink
{
    public const string Scheme = "tunaos-media-writer";
    public const string Action = "build";

    /// <summary>True for a command-line argument that is one of our links (any case).</summary>
    public static bool IsLink(string arg) => arg.StartsWith(Scheme + ":", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The arguments a launch may act on. The URL protocol command is
    /// <c>"TunaOSMediaWriter.exe" "%1"</c> and Windows puts the link in place of <c>%1</c>
    /// as it received it. A double quote inside the link ends that argument, and the rest of
    /// the link arrives as further arguments that the caller chose. Such a launch always
    /// starts with the link, so a command line whose first argument is a link is that link
    /// and nothing else. Any other command line (a person or CI typed it) is returned unchanged.
    /// </summary>
    public static IReadOnlyList<string> TrustedArguments(IReadOnlyList<string> args) =>
        args.Count > 0 && IsLink(args[0].TrimStart()) ? [args[0].TrimStart()] : args;

    /// <summary>The <c>--target</c> value, checked for the shape of a catalog target id.</summary>
    public static string TargetId(string value) =>
        TargetIdPattern().IsMatch(value) ? value : throw new LaunchLinkException(LinkFailure.InvalidTargetId, value);

    /// <summary>The target id of a <c>tunaos-media-writer://build?target=ID</c> link.</summary>
    public static string TargetIdFromUri(string link)
    {
        if (!Uri.TryCreate(link, UriKind.Absolute, out var uri) || !uri.Scheme.Equals(Scheme, StringComparison.OrdinalIgnoreCase))
        {
            throw new LaunchLinkException(LinkFailure.NotALink, link);
        }

        if (!uri.Host.Equals(Action, StringComparison.OrdinalIgnoreCase) || uri.AbsolutePath is not ("" or "/"))
        {
            throw new LaunchLinkException(LinkFailure.UnknownAction, link);
        }

        var targets = uri.Query.TrimStart('?')
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .Where(kv => kv[0] == "target" && kv.Length == 2 && kv[1].Length > 0)
            .Select(kv => Uri.UnescapeDataString(kv[1]))
            .ToList();
        if (targets.Count != 1)
        {
            throw new LaunchLinkException(LinkFailure.MissingTarget, link);
        }

        return TargetId(targets[0]);
    }

    // TODO(writer-665): not compiled on this host; the Windows CI job covers it.
    // Mirrors the tested Python parser in desktop/linux/launch.py.
    /// <summary>The optional <c>cell</c> and <c>digest</c> of a build link (empty when absent).</summary>
    public static (string Cell, string Digest) CellAndDigestFromUri(string link)
    {
        if (!Uri.TryCreate(link, UriKind.Absolute, out var uri) || !uri.Scheme.Equals(Scheme, StringComparison.OrdinalIgnoreCase))
        {
            throw new LaunchLinkException(LinkFailure.NotALink, link);
        }

        List<string> Values(string name) => uri.Query.TrimStart('?')
            .Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .Where(kv => kv[0] == name && kv.Length == 2 && kv[1].Length > 0)
            .Select(kv => Uri.UnescapeDataString(kv[1]))
            .ToList();
        var cells = Values("cell");
        var digests = Values("digest");
        if (cells.Count > 1 || digests.Count > 1)
        {
            throw new LaunchLinkException(LinkFailure.InvalidCell, link);
        }

        var cell = cells.Count == 1 ? cells[0] : "";
        var digest = digests.Count == 1 ? digests[0] : "";
        if (cell.Length > 0 && (cell.Length > 1024 || !CellPattern().IsMatch(cell)))
        {
            throw new LaunchLinkException(LinkFailure.InvalidCell, cell);
        }

        if (digest.Length > 0)
        {
            if (!DigestPattern().IsMatch(digest))
            {
                throw new LaunchLinkException(LinkFailure.InvalidDigest, digest);
            }

            if (cell.Length == 0)
            {
                throw new LaunchLinkException(LinkFailure.InvalidDigest, link);
            }
        }

        return (cell, digest);
    }

    /// <summary>base:desktop:os/arch[/variant], as the catalog's target ids are spelled.</summary>
    [GeneratedRegex(@"\A[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*:[a-z0-9]+(/[a-z0-9._-]+)+\z")]
    private static partial Regex TargetIdPattern();

    /// <summary>A manifest digest pins the exact image bytes a cell link means.</summary>
    [GeneratedRegex(@"\Asha256:[0-9a-fA-F]{64}\z")]
    private static partial Regex DigestPattern();

    /// <summary>
    /// A link is untrusted input, and the app shows the catalog's name for the target while it
    /// fetches the cell. So a link may only name an image in the registry namespace TunaOS CI
    /// publishes to: never another registry, a local OCI layout directory, or a value the fetch
    /// engine could read as an option. The digest comes from the same link and proves nothing
    /// about the publisher.
    /// </summary>
    [GeneratedRegex(@"\Aghcr\.io/tuna-os/[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*(?:/[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[0-9a-f]{64})?\z")]
    private static partial Regex CellPattern();
}
