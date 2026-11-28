// SPDX-License-Identifier: MPL-2.0
package wave_workbench_uvm_phases;
  import uvm_pkg::*;

  localparam int max_nodes = 1024;
  uvm_phase nodes[max_nodes];
  string domains[max_nodes];
  string schedules[max_nodes];
  int node_count;
  bit truncated;

  class phase_observer extends uvm_phase_cb;
    local bit indexed[uvm_phase];

    function new();
      super.new("wave_workbench_phase_observer");
    endfunction

    local function void refresh();
      uvm_domain registered_domains[string];
      uvm_phase pending[$];
      uvm_phase phase;
      uvm_phase successors[];
      bit enqueued[uvm_phase];

      uvm_domain::get_domains(registered_domains);
      foreach (registered_domains[name]) begin
        registered_domains[name].get_adjacent_successor_nodes(successors);
        foreach (successors[i]) begin
          if (enqueued.exists(successors[i])) continue;
          enqueued[successors[i]] = 1;
          pending.push_back(successors[i]);
        end
      end

      indexed.delete();
      node_count = 0;
      while (pending.size() > 0 && node_count < max_nodes) begin
        phase = pending.pop_front();
        nodes[node_count] = phase;
        domains[node_count] = phase.get_domain_name();
        schedules[node_count] = phase.get_schedule_name();
        indexed[phase] = 1;
        node_count++;
        phase.get_adjacent_successor_nodes(successors);
        foreach (successors[i]) begin
          if (enqueued.exists(successors[i])) continue;
          enqueued[successors[i]] = 1;
          pending.push_back(successors[i]);
        end
      end
      truncated = pending.size() > 0;
    endfunction

    virtual function void phase_state_change(uvm_phase phase, uvm_phase_state_change change);
      if (phase.get_phase_type() != UVM_PHASE_NODE) return;
      if ((!truncated && !indexed.exists(phase)) ||
          (phase.get_domain_name() == "common" && phase.get_name() == "end_of_elaboration" &&
            change.get_state() == UVM_PHASE_ENDED)) refresh();
    endfunction
  endclass

  phase_observer observer;
  function automatic void install();
    if (observer != null) return;
    observer = new();
    uvm_phase_cb_pool::add(null, observer);
  endfunction
endpackage
