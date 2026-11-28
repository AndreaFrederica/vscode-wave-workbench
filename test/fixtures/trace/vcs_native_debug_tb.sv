// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module native_debug_tb;
  import uvm_pkg::*;
  `include "uvm_macros.svh"

  class payload extends uvm_sequence_item;
    `uvm_object_utils(payload)
    rand bit [3:0] op;
    constraint opcode { op inside {[2:5]}; }
    function new(string name = "payload");
      super.new(name);
    endfunction
  endclass

  class override_payload extends payload;
    `uvm_object_utils(override_payload)
    int marker = 17;
    function new(string name = "override_payload");
      super.new(name);
    endfunction
  endclass

  payload request;
  int first_result, second_result;

  task automatic inner(input int id, output int result);
    int local_value = id;
    #1;
    local_value++; local_value *= 2;
    result = local_value;
  endtask

  task automatic outer(input int id, output int result);
    inner(id + 3, result);
  endtask

  class debug_sequence extends uvm_sequence #(payload);
    `uvm_object_utils(debug_sequence)
    function new(string name = "debug_sequence");
      super.new(name);
    endfunction
    virtual task body();
      request = payload::type_id::create("request");
      if (!request.randomize())
        `uvm_fatal("SOLVER", "Payload constraint failed")
      `uvm_info("FACTORY", request.get_type_name(), UVM_NONE)
    endtask
  endclass

  class debug_test extends uvm_test;
    `uvm_component_utils(debug_test)
    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction
    virtual function void build_phase(uvm_phase phase);
      super.build_phase(phase);
      payload::type_id::set_type_override(override_payload::get_type());
    endfunction
    virtual task run_phase(uvm_phase phase);
      debug_sequence seq;
      phase.raise_objection(this);
      seq = debug_sequence::type_id::create("seq");
      seq.start(null);
      fork
        outer(7, first_result);
        outer(15, second_result);
      join
      phase.drop_objection(this);
    endtask
  endclass

  initial run_test("debug_test");
endmodule
