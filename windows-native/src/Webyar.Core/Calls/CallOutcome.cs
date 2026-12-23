namespace Webyar.Core.Calls;

/// <summary>How a call in a contact's history stands.</summary>
public enum CallOutcome
{
    /// <summary>Waiting, ringing, connecting or on: nothing to say about its end yet.</summary>
    Open,

    /// <summary>Talked and over.</summary>
    Completed,

    /// <summary>Over without a conversation.</summary>
    Missed,
}

public static class CallOutcomes
{
    /// <summary>Only a call the server calls ended is completed; a state this build does not know is not.</summary>
    public static CallOutcome Of(string? state) => state switch
    {
        "ended" => CallOutcome.Completed,
        "missed" or "no_answer" or "rejected" or "failed" or "cancelled" => CallOutcome.Missed,
        _ => CallOutcome.Open,
    };
}
