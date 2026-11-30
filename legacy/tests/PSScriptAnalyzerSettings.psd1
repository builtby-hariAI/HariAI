# Built by Hari - MIT License
# PSScriptAnalyzer settings for Run-Tests.ps1. Errors fail the run. Warnings are listed but do not fail it;
# the rules below are excluded because the scripts use them on purpose (console installers, best-effort try/catch).
@{
    Severity     = @('Error', 'Warning')
    ExcludeRules = @(
        'PSAvoidUsingWriteHost',
        'PSAvoidUsingEmptyCatchBlock',
        'PSUseShouldProcessForStateChangingFunctions',
        'PSUseSingularNouns',
        'PSReviewUnusedParameter'
    )
}
