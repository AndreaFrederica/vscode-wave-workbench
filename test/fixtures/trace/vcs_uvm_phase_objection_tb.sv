// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module domains_tb;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  class worker extends uvm_component;
    time hold;
    function new(string name, uvm_component parent, time hold);
      super.new(name,parent);
      this.hold=hold;
    endfunction
    virtual task main_phase(uvm_phase phase);
      phase.raise_objection(this, "worker");
      #(hold);
      phase.drop_objection(this, "worker");
    endtask
  endclass
  class capture_step extends uvm_task_phase;
    static capture_step singleton;
    function new(); super.new("capture"); endfunction
    static function capture_step instance();
      if (singleton == null) singleton = new();
      return singleton;
    endfunction
    virtual task exec_task(uvm_component comp, uvm_phase phase);
      if (comp.get_name() == "alpha_worker" || comp.get_name() == "beta_worker") begin
        phase.raise_objection(comp);
        #1;
        phase.drop_objection(comp);
      end
    endtask
  endclass
  class domain_test extends uvm_test;
    `uvm_component_utils(domain_test)
    worker alpha_worker, beta_worker;
    uvm_domain alpha, beta;
    function new(string name, uvm_component parent);
      super.new(name,parent);
    endfunction
    function void add_capture(uvm_domain domain);
      uvm_phase outer_schedule = new("outer", UVM_PHASE_SCHEDULE);
      uvm_phase inner_schedule = new("inner", UVM_PHASE_SCHEDULE);
      inner_schedule.add(capture_step::instance());
      outer_schedule.add(inner_schedule);
      domain.add(outer_schedule, .before_phase(domain.find_by_name("uvm_sched")));
    endfunction
    virtual function void build_phase(uvm_phase phase);
      super.build_phase(phase);
      alpha_worker=new("alpha_worker",this,3);
      beta_worker=new("beta_worker",this,5);
      alpha=new("alpha");
      beta=new("beta");
      alpha_worker.set_domain(alpha);
      beta_worker.set_domain(beta);
      add_capture(alpha);
      add_capture(beta);
    endfunction
    virtual task run_phase(uvm_phase phase);
      phase.raise_objection(this, "keep runtime domains active");
      #7;
      phase.drop_objection(this);
    endtask
  endclass
  initial begin
    wave_workbench_uvm_phases::install();
    run_test("domain_test");
  end
endmodule
