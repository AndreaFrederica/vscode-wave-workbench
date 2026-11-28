// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <cstdint>
#include <functional>
#include <string>

// Return a live snapshot at the entry point, with the supplied next event ordinal.
void wave_workbench_set_statement_sampler(
    std::function<std::string(std::uint64_t, std::uint64_t)> sampler);

void wave_workbench_begin_slot(std::uint64_t tick);
struct WaveWorkbenchExecutionCheckpoint {
  std::uint64_t next_ordinal;
  std::uint64_t next_external_ordinal;
};
bool wave_workbench_execution_checkpoint(WaveWorkbenchExecutionCheckpoint &state);
void wave_workbench_restore_execution(std::uint64_t tick,
                                       WaveWorkbenchExecutionCheckpoint state);
struct WaveWorkbenchExternalStamp {
  std::uint64_t tick;
  std::uint64_t ordinal;
};
WaveWorkbenchExternalStamp wave_workbench_stamp_external();
void wave_workbench_observe_external(const char *instance, const char *signal,
                                     const char *statement, const char *operation,
                                     const char *value = nullptr);
void wave_workbench_external_step(const char *statement, const char *operation,
                                  const char *value = nullptr);
void wave_workbench_external_step(const char *statement, const char *operation,
                                  const char *value, WaveWorkbenchExternalStamp stamp);
bool wave_workbench_observe_nba(const char *instance, const char *signal,
                                const char *value);
bool wave_workbench_nba_evaluation(const char *instance, const char *signal,
                                   const char *statement,
                                   std::uint64_t &ordinal);
bool wave_workbench_record_nba_commit(const char *instance, const char *signal,
                                      std::uint64_t evaluation,
                                      const char *value, bool end_of_slot);
bool wave_workbench_record_nba_superseded(const char *instance,
                                          const char *signal,
                                          std::uint64_t evaluation,
                                          std::uint64_t replacement);
std::uint64_t wave_workbench_stage_nba(const char *instance, const char *signal,
                                      const char *statement, std::uint64_t pending);
void wave_workbench_commit_nba(const char *instance, const char *signal,
                               std::uint64_t pending, std::uint64_t value,
                               unsigned width);
void wave_workbench_finish_execution(std::uint64_t tick);
