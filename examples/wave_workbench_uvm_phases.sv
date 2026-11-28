// SPDX-License-Identifier: MPL-2.0
package wave_workbench_uvm_phases;
  import uvm_pkg::*;

  localparam int max_nodes = 1024;
  uvm_phase nodes[max_nodes];
  string domains[max_nodes];
  string schedules[max_nodes];
  int node_count;
  bit truncated;
  int objection_totals[max_nodes];
  int objection_owner[uvm_objection];

  class objection_observer extends uvm_objection_callback;
    `ifdef WAVE_WORKBENCH_UVM_OBJECTION_FSDB
    local longint unsigned streams[int];
    `endif

    function new();
      super.new("wave_workbench_objection_observer");
    endfunction

    local function void observe(uvm_objection objection, uvm_object obj,
                                uvm_object source_obj, string description,
                                int delta, string action);
      int index;
      bit resets_phase = action == "cleared" || action == "phase_ended";
      if (!objection_owner.exists(objection)) return;
      index = objection_owner[objection];
      if (index < 0) return;
      objection_totals[index] = resets_phase ? 0 : objection.get_objection_total();
      `ifdef WAVE_WORKBENCH_UVM_OBJECTION_FSDB
      begin
        int phase_id = nodes[index].get_inst_id();
        int objection_id = objection.get_inst_id();
        int count = resets_phase ? 0 : objection.get_objection_count(obj);
        int total = resets_phase ? 0 : objection.get_objection_total(obj);
        int lifecycle_ordered = 1;
        string domain = domains[index];
        string schedule = schedules[index];
        string phase = nodes[index].get_name();
        string source = source_obj == null ? "" : source_obj.get_full_name();
        string target = obj == null ? "" : obj.get_full_name();
        int source_id = source_obj == null ? -1 : source_obj.get_inst_id();
        int target_id = obj == null ? -1 : obj.get_inst_id();
        longint unsigned record_handle;
        if (!streams.exists(phase_id)) begin
          streams[phase_id] = $fsdbTrans_create_stream_begin(
            $sformatf("WaveWorkbench.UVM.OBJECTION[%0d]", phase_id));
          $fsdbTrans_create_stream_end(streams[phase_id]);
        end
        record_handle = $fsdbTrans_begin(streams[phase_id], "+type+transaction");
        $fsdbTrans_set_label(record_handle, action);
        $fsdbTrans_add_attribute(record_handle, phase_id);
        $fsdbTrans_add_attribute(record_handle, objection_id);
        $fsdbTrans_add_attribute(record_handle, domain);
        $fsdbTrans_add_attribute(record_handle, schedule);
        $fsdbTrans_add_attribute(record_handle, phase);
        $fsdbTrans_add_attribute(record_handle, source);
        $fsdbTrans_add_attribute(record_handle, target);
        $fsdbTrans_add_attribute(record_handle, source_id);
        $fsdbTrans_add_attribute(record_handle, target_id);
        $fsdbTrans_add_attribute(record_handle, action);
        $fsdbTrans_add_attribute(record_handle, description);
        $fsdbTrans_add_attribute(record_handle, delta);
        $fsdbTrans_add_attribute(record_handle, count);
        $fsdbTrans_add_attribute(record_handle, total);
        $fsdbTrans_add_attribute(record_handle, lifecycle_ordered);
        $fsdbTrans_end(record_handle);
      end
      `endif
    endfunction

    function void phase_cleanup(uvm_phase phase, string reason);
      uvm_objection objection = phase.get_objection();
      if (objection == null) return;
      if (objection.get_objection_total() != 0) begin
        observe(objection, null, null, reason, 0, "cleared");
        return;
      end
      `ifdef WAVE_WORKBENCH_UVM_OBJECTION_FSDB
      if (streams.exists(phase.get_inst_id()))
        observe(objection, null, null, reason, 0, "phase_ended");
      `endif
    endfunction

    function void reported_clear(uvm_objection objection, string reason);
      int index;
      if (!objection_owner.exists(objection)) return;
      index = objection_owner[objection];
      if (index >= 0 && objection_totals[index] > 0)
        observe(objection, null, null, reason, 0, "cleared");
    endfunction

    virtual function void raised(uvm_objection objection, uvm_object obj,
                                 uvm_object source_obj, string description, int count);
      observe(objection, obj, source_obj, description, count, "raised");
    endfunction

    virtual function void dropped(uvm_objection objection, uvm_object obj,
                                  uvm_object source_obj, string description, int count);
      observe(objection, obj, source_obj, description, count, "dropped");
    endfunction

    virtual task all_dropped(uvm_objection objection, uvm_object obj,
                             uvm_object source_obj, string description, int count);
      observe(objection, obj, source_obj, description, count, "all_dropped");
    endtask
  endclass

  objection_observer objections;

  class objection_clear_observer extends uvm_report_catcher;
    function new();
      super.new("wave_workbench_objection_clear_observer");
    endfunction

    virtual function action_e catch();
      uvm_objection objection;
      if (get_id() == "OBJTN_CLEAR" && $cast(objection, get_client()))
        objections.reported_clear(objection, get_message());
      return THROW;
    endfunction
  endclass

  class phase_observer extends uvm_phase_cb;
    local bit indexed[uvm_phase];

    function new();
      super.new("wave_workbench_phase_observer");
    endfunction

    local function void refresh();
      uvm_domain registered_domains[string];
      uvm_phase pending[$];
      uvm_phase phase;
      uvm_objection objection;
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
      objection_owner.delete();
      node_count = 0;
      while (pending.size() > 0 && node_count < max_nodes) begin
        phase = pending.pop_front();
        nodes[node_count] = phase;
        domains[node_count] = phase.get_domain_name();
        schedules[node_count] = phase.get_schedule_name();
        objection = phase.get_objection();
        objection_totals[node_count] = objection == null ? 0 : objection.get_objection_total();
        if (objection != null) begin
          if (objection_owner.exists(objection)) begin
            if (objection_owner[objection] >= 0) objection_totals[objection_owner[objection]] = -1;
            objection_totals[node_count] = -1;
            objection_owner[objection] = -1;
          end
          else objection_owner[objection] = node_count;
        end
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
      // UVM clears the phase objection after this callback without a drop callback.
      case (change.get_state())
        UVM_PHASE_JUMPING: objections.phase_cleanup(phase, "Phase ended prematurely");
        UVM_PHASE_CLEANUP: objections.phase_cleanup(phase, "Phase cleanup");
        default: ;
      endcase
    endfunction
  endclass

  phase_observer observer;
  objection_clear_observer clears;
  function automatic void install();
    if (observer != null) return;
    observer = new();
    objections = new();
    clears = new();
    uvm_phase_cb_pool::add(null, observer);
    uvm_objection_cbs_t::add(null, objections);
    uvm_report_cb::add(null, clears, UVM_PREPEND);
  endfunction
endpackage
